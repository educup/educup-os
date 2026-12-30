import type { Executor } from "@agenteschat/db";
import { type Database, rowsOf, schema, sql } from "@agenteschat/db";
import { githubRef } from "@agenteschat/live/github";
import { ConflictError } from "./errors";
import type { IssueStatus } from "./issues";
import { requirePermission } from "./organizations";
import { taskSeenSql } from "./task-access";

type Match = { number: number; title: string; status: IssueStatus; project: string | null };
type Request = { target: string; resolve: (rows: Match[]) => void; reject: (reason: unknown) => void };
const pending = new WeakMap<Database, Map<string, Request[]>>();

/** Call only after authorizing the GitHub resource and the message. Batch this viewer's
 * cards in the same turn. Never retain a result across requests or share it between readers. */
export async function githubTaskMatches(db: Database, orgId: string, userId: string, href: string): Promise<Match[]> {
  const ref = githubRef(href.split("#")[0] ?? "");
  if (!ref || (ref.kind !== "issue" && ref.kind !== "pull")) return [];
  const target = ref.repository + "/" + (ref.kind === "pull" ? "pull" : "issues") + "/" + ref.resource;
  const batches = pending.get(db) ?? new Map<string, Request[]>();
  pending.set(db, batches);
  const key = JSON.stringify([orgId, userId]);
  let requests = batches.get(key);
  if (!requests || requests.length >= 32) {
    const group: Request[] = [];
    batches.set(key, group);
    requests = group;
    setImmediate(async () => {
      if (batches.get(key) === group) batches.delete(key);
      try {
        await requirePermission(db, userId, orgId, "read");
        const targets = [...new Set(group.map((r) => r.target))];
        const rows = rowsOf<Match & { target: string }>(
          await db.execute(sql`
          with matched as (
            select distinct issues.number,issues.title,issues.status,p.name as project,link.target
            from ${schema.issues} issues
            left join ${schema.issueProjects} p on p.id=issues.project_id and p.org_id=issues.org_id
            cross join lateral (
              select substring(lower(url) from '^https://(?:www[.])?github[.]com/([a-z0-9_-]+/[a-z0-9._-]+/(?:issues|pull)/[0-9]+)(?:[/?#]|$)') as target
              from (
                select issues.github_url as url
                union all select pr->>'url' from jsonb_array_elements(issues.pull_requests) pr
              ) urls
            ) link
            where issues.org_id=${orgId}::uuid and ${taskSeenSql("issues", sql`${userId}::text`)}
              and link.target in (${sql.join(
                targets.map((url) => sql`${url}`),
                sql`,`,
              )})
          )
          select * from (
            select *,row_number() over(partition by target order by number desc) as position from matched
          ) ranked where position<=5 order by number desc
        `),
        );
        for (const r of group)
          r.resolve(
            rows
              .filter((row) => row.target === r.target)
              .map(({ number, title, status, project }) => ({ number, title, status, project })),
          );
      } catch (error) {
        for (const r of group) r.reject(error);
      }
    });
  }
  const group = requests;
  return new Promise((resolve, reject) => group.push({ target, resolve, reject }));
}

/** One primary issue per workspace, including manual links and imports. PRs are
 * separate many-to-many relationships. Keep the conflict opaque to other readers. */
export async function guardGithubIssue(tx: Executor, orgId: string, url: string | null | undefined, taskId?: string) {
  if (!url) return;
  const primary = /^https:\/\/(?:www\.)?github\.com\/([-\w]+\/[-.\w]+\/issues\/[1-9]\d*)(?:[/?#]|$)/i
    .exec(url)?.[1]
    ?.toLowerCase();
  if (!primary) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${orgId + "/" + primary}::text,0))`);
  const rows = rowsOf<{ id: string }>(
    await tx.execute(sql`select id from ${schema.issues}
    where org_id=${orgId}::uuid and substring(lower(github_url) from '^https://(?:www[.])?github[.]com/([a-z0-9_-]+/[a-z0-9._-]+/issues/[0-9]+)(?:[/?#]|$)')=${primary}
    ${taskId ? sql`and id<>${taskId}::uuid` : sql``} limit 1`),
  );
  if (rows.length) throw new ConflictError("This GitHub link cannot be used for this task");
}

/** A card opens one new task for a PR. An explicit attachment may still link it to
 * several existing tasks. Serialize both paths on the canonical resource, never
 * echoing an existing (possibly restricted) task in the error. */
export async function reserveTaskPull(tx: Executor, orgId: string, url: string, creating: boolean) {
  const target = /^https:\/\/(?:www\.)?github\.com\/([-\w]+\/[-.\w]+\/pull\/[1-9]\d*)(?:[/?#]|$)/i
    .exec(url)?.[1]
    ?.toLowerCase();
  if (!target) return;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${orgId + "/" + target}::text,0))`);
  if (!creating) return;
  const rows = rowsOf<{ id: string }>(
    await tx.execute(sql`select id from ${schema.issues}
    where org_id=${orgId}::uuid and exists (
      select 1 from jsonb_array_elements(pull_requests) pr
      where substring(lower(pr->>'url') from '^https://(?:www[.])?github[.]com/([a-z0-9_-]+/[a-z0-9._-]+/pull/[0-9]+)(?:[/?#]|$)')=${target}
    ) limit 1`),
  );
  if (rows.length) throw new ConflictError("This GitHub link cannot be used for this task");
}

export type GithubSync = {
  state: "active" | "completed" | "paused" | "disconnected" | "conflict" | "pending" | "error";
  draft: boolean;
  lastSuccess: string | null;
};

/** Only local operational metadata. No provider content, identifiers, permissions or conflict values. */
function syncRows(orgId: string, ids?: string[]) {
  const named = ids ? sql`and i.id=any(${`{${ids.join(",")}}`}::uuid[])` : sql``;
  // A task whose issue is not there yet has no link: its request says so.
  return sql`select l.task_id, l.destination is null as draft, c.last_success,
 case when c.state is null then 'disconnected'
      when c.state <> 'active' then c.state
      when l.provider='github-team' and l.base->'descriptionConflict' ? 'choice' then 'pending'
      when e.conflict or (l.provider='github-team' and l.base ? 'descriptionConflict') then 'conflict'
      when c.failures > 0 or e.failed or d.checkpoint='failed' then 'error'
      when e.pending or d.checkpoint='pending' then 'pending'
      else 'active' end as state
 from ${schema.taskExternalLinks} l
 join ${schema.issues} i on i.id=l.task_id and i.org_id=l.org_id
 left join ${schema.projectIntegrations} c on c.org_id=l.org_id and c.provider=l.provider and c.connection_id=l.connection_id and c.project_id=i.project_id
 left join ${schema.projectSyncEvents} d on d.org_id=l.org_id and d.provider='github-team' and d.provider=l.provider
   and d.connection_id=l.connection_id and d.delivery='delegate:'||i.id::text
 left join (
 select provider,connection_id,resource_id,bool_or(checkpoint='conflict') as conflict, bool_or(checkpoint='failed') as failed, bool_or(checkpoint in ('queued','pending','sending','creating','attach')) as pending
 from ${schema.projectSyncEvents} where org_id=${orgId}::uuid and provider in ('github','github-team') and checkpoint in ('queued','pending','sending','creating','attach','conflict','failed')
 group by provider,connection_id,resource_id
 ) e on e.provider=l.provider and e.connection_id=l.connection_id and e.resource_id=l.resource_id
 where l.org_id=${orgId}::uuid and l.provider in ('github','github-team') ${named}
 union all
 select i.id, false, c.last_success, case when c.state <> 'active' then c.state
   when r.checkpoint='failed' or d.checkpoint='failed' or c.failures>0 then 'error' else 'pending' end
 from ${schema.projectSyncEvents} r
 join ${schema.issues} i on i.id::text=r.resource_id and i.org_id=r.org_id
 join ${schema.projectIntegrations} c on c.org_id=r.org_id and c.provider=r.provider and c.connection_id=r.connection_id and c.project_id=i.project_id
 left join ${schema.projectSyncEvents} d on d.org_id=r.org_id and d.provider=r.provider and d.connection_id=r.connection_id
   and d.delivery='delegate:'||i.id::text
 where r.org_id=${orgId}::uuid and r.provider='github-team' and r.checkpoint in ('queued','creating','failed')
 and r.delivery='publish:'||i.id::text
 and not exists (select from ${schema.taskExternalLinks} l where l.org_id=r.org_id and l.task_id=i.id) ${named}`;
}

export async function githubSyncByTask(db: Database, orgId: string, ids: string[]) {
  const result = new Map<string, GithubSync>();
  if (!ids.length) return result;
  const states = rowsOf<{
    task_id: string;
    state: GithubSync["state"];
    draft: boolean;
    last_success: string | Date | null;
  }>(await db.execute(syncRows(orgId, ids)));
  for (const r of states)
    result.set(r.task_id, {
      state: r.state,
      draft: r.draft,
      lastSuccess: r.last_success ? new Date(r.last_success).toISOString() : null,
    });
  return result;
}

/** Search qualifiers apply before the board's limit, alongside the same task access checks. */
export function githubTaskFilter(orgId: string, search: string) {
  const [first, ...rest] = search.split(/\s+/);
  const token = first?.toLowerCase() ?? "";
  const repo = /^repo:([-\w]+\/[-.\w]+)$/.exec(token)?.[1];
  const state = /^sync:(active|completed|paused|disconnected|conflict|pending|error)$/.exec(token)?.[1];
  const i = schema.issues;
  const pr = sql`jsonb_array_length(${i.pullRequests})>0 or ${i.githubUrl} ~* '/pull/[0-9]+'`;
  const filter = repo
    ? sql`exists(select from (select ${i.githubUrl} as href union all select pr->>'url' from jsonb_array_elements(${i.pullRequests}) pr) refs where substring(lower(href) from '^https://(?:www[.])?github[.]com/([a-z0-9_-]+/[a-z0-9._-]+)/')=${repo})`
    : token === "has:pr"
      ? sql`(${pr})`
      : token === "provider:github"
        ? sql`(${i.githubUrl} is not null or ${pr} or exists(select from ${schema.taskExternalLinks} l where l.org_id=${i.orgId} and l.task_id=${i.id} and l.provider in ('github','github-team')))`
        : state
          ? sql`${i.id} in (select task_id from (${syncRows(orgId)}) sync where state=${state})`
          : undefined;
  return { filter, q: filter ? rest.join(" ") : search };
}
