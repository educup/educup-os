import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { githubRef } from "@agenteschat/live/github";
import { can, getMembership, requireChangePermission } from "../organizations";
import { projectPageDigest } from "../project-reconcile";
import type { GitHubAppAccess } from "./github-call";
import { projectApi, projectBinding } from "./github-projects-api";

const {
  issues,
  issueProjects,
  projectIntegrations: configs,
  projectItemLinks: items,
  taskExternalLinks: links,
  projectSyncEvents: events,
} = schema;
type Reader = { orgId: string; actorId: string; taskId: string };
type Comment = { id: string; url: string; body: string; author: string; createdAt: string };

// A URL typed on a local task never grants publication rights. Check the immutable
// issue, repository, project and membership in the selected installation.
async function target(db: Database, { orgId, taskId, actorId }: Reader) {
  const actor = await getMembership(db, actorId, orgId, { fresh: true });
  if (!can(actor, "manage_connectors") || !can(actor, "post")) return null;
  await requireChangePermission(db, actorId, orgId, "post");
  const [row] = await db
    .select({
      resourceId: links.resourceId,
      destination: links.destination,
      installation: links.connectionId,
      remoteProject: configs.remoteProject,
      version: configs.version,
      settings: configs.settings,
      itemId: items.itemId,
      url: issues.githubUrl,
    })
    .from(issues)
    .innerJoin(
      issueProjects,
      and(eq(issueProjects.orgId, orgId), eq(issueProjects.id, issues.projectId), isNull(issueProjects.archivedAt)),
    )
    .innerJoin(links, and(eq(links.orgId, orgId), eq(links.taskId, issues.id), eq(links.provider, "github")))
    .innerJoin(
      configs,
      and(
        eq(configs.orgId, orgId),
        eq(configs.projectId, issues.projectId),
        eq(configs.provider, "github"),
        eq(configs.connectionId, links.connectionId),
        eq(configs.mode, "two-way"),
        eq(configs.state, "active"),
      ),
    )
    .innerJoin(
      items,
      and(
        eq(items.orgId, orgId),
        eq(items.provider, "github"),
        eq(items.connectionId, links.connectionId),
        eq(items.remoteProject, configs.remoteProject),
        eq(items.resourceId, links.resourceId),
      ),
    )
    .where(and(eq(issues.orgId, orgId), eq(issues.id, taskId), eq(issues.restricted, false), isNull(issues.channelId)));
  if (!row?.destination || !row.url || githubRef(row.url)?.kind !== "issue") return null;
  const settings = row.settings as { actorId: string; destinations: string[] };
  if (settings.actorId !== actorId || !settings.destinations.includes(row.destination)) return null;
  return { ...row, url: row.url };
}

type Remote = {
  node: {
    project: { id: string; public: boolean };
    content: {
      id: string;
      url: string;
      locked: boolean;
      repository: { id: string; visibility: string; isArchived: boolean; owner: { login: string } };
      comments?: { nodes: Array<Omit<Comment, "author"> & { author: { login: string } | null }> };
    };
  };
};
// Read directly from GitHub on each opening. Webhook data cannot resurrect an edited,
// deleted or newly restricted comment and posted comments have only one source.
async function load(db: Database, access: GitHubAppAccess, reader: Reader, includeComments: boolean) {
  const row = await target(db, reader);
  if (!row) return null;
  const identity = { ...reader, installation: row.installation };
  const binding = await projectBinding(db, identity);
  const call = projectApi(db, access, identity);
  const data = await call<Remote>(
    `query ExternalComments($item:ID!, $comments:Boolean!){
    node(id:$item){... on ProjectV2Item{project{id public} content{... on Issue{
      id url locked repository{id visibility isArchived owner{login}}
      comments(last:30) @include(if:$comments){nodes{id url body createdAt author{login}}}
    }}}}}`,
    { item: row.itemId, comments: includeComments },
  );
  const node = data.node,
    issue = node?.content;
  if (
    !node?.project?.public ||
    node.project.id !== row.remoteProject ||
    !issue ||
    issue.id !== row.resourceId ||
    issue.url !== row.url ||
    issue.locked ||
    issue.repository.id !== row.destination ||
    issue.repository.visibility !== "PUBLIC" ||
    issue.repository.isArchived ||
    issue.repository.owner.login.toLowerCase() !== binding.accountLogin.toLowerCase()
  )
    return null;
  if (projectPageDigest(await target(db, reader)) !== projectPageDigest(row)) return null;
  const unique = new Map<string, Comment>();
  for (const comment of issue.comments?.nodes ?? []) {
    if (
      !comment?.id ||
      !comment.url.startsWith(issue.url + "#issuecomment-") ||
      githubRef(comment.url)?.kind !== "comment"
    )
      continue;
    unique.set(comment.id, {
      id: comment.id,
      url: comment.url,
      author: comment.author?.login ?? "ghost",
      body: comment.body.slice(0, 8000),
      createdAt: comment.createdAt,
    });
  }
  return { row, call, comments: [...unique.values()] };
}

export async function githubIssueComments(db: Database, access: GitHubAppAccess, reader: Reader) {
  const result = await load(db, access, reader, true);
  return { url: result?.row.url ?? null, comments: result?.comments ?? [] };
}

export async function publishGitHubIssueComment(
  db: Database,
  access: GitHubAppAccess,
  input: Reader & { url: string; body: string; requestId: string },
) {
  if (!input.body.trim() || input.body.length > 8000) throw Error("comment.invalid");
  const result = await load(db, access, input, false);
  if (!result || result.row.url !== input.url) throw Error("comment.denied");
  const { row, call } = result;
  const { orgId, actorId, taskId, requestId } = input;
  const delivery = projectPageDigest(["github-comment", actorId, taskId, requestId]);
  const scope = { orgId, provider: "github", connectionId: row.installation, delivery };
  const where = and(
    eq(events.orgId, orgId),
    eq(events.provider, "github"),
    eq(events.connectionId, row.installation),
    eq(events.delivery, delivery),
  );
  // Never retry an ambiguous submission. Reserve the operation before the mutation,
  // without persisting its text or placing internal comments on a sync queue.
  const [reserved] = await db
    .insert(events)
    .values({
      ...scope,
      actorId,
      resourceId: row.resourceId,
      origin: "local",
      checkpoint: "comment-sending",
      attempts: 1,
    })
    .onConflictDoNothing()
    .returning({ delivery: events.delivery });
  if (!reserved) {
    const [previous] = await db.select().from(events).where(where);
    if (previous?.checkpoint === "comment-sent" && previous.resourceId === row.resourceId) return { ok: true as const };
    throw Error("comment.unconfirmed");
  }
  if (projectPageDigest(await target(db, input)) !== projectPageDigest(row)) throw Error("comment.stale");
  const data = await call<{ addComment: { commentEdge: { node: { id: string; url: string } } } }>(
    "mutation PublishComment($input:AddCommentInput!){addComment(input:$input){commentEdge{node{id url}}}}",
    { input: { subjectId: row.resourceId, body: input.body, clientMutationId: delivery } },
    { issues: "write" },
  );
  const posted = data.addComment?.commentEdge?.node;
  if (!posted?.id || !posted.url.startsWith(row.url + "#issuecomment-")) throw Error("comment.unconfirmed");
  await db.update(events).set({ checkpoint: "comment-sent" }).where(where);
  return { ok: true as const };
}

// Only a verified delivery may reach this function. Store no external text, names or
// URLs. The live comment list reconciles deletions, reordering and missed deliveries.
export async function recordGitHubCommentDelivery(
  db: Database,
  payload: Record<string, unknown>,
  delivery: string | null,
) {
  const installation = (payload.installation as { id?: number })?.id;
  const resourceId = (payload.issue as { node_id?: string })?.node_id;
  const destination = (payload.repository as { node_id?: string })?.node_id;
  if (
    !delivery ||
    delivery.length > 128 ||
    !Number.isSafeInteger(installation) ||
    !installation ||
    typeof resourceId !== "string" ||
    typeof destination !== "string" ||
    (payload.repository as { private?: boolean }).private !== false
  )
    return false;
  const bindings = schema.githubAppInstallations;
  const [bound] = await db
    .select({ orgId: bindings.orgId })
    .from(bindings)
    .innerJoin(
      links,
      and(
        eq(links.orgId, bindings.orgId),
        eq(links.provider, "github"),
        eq(links.connectionId, String(installation)),
        eq(links.resourceId, resourceId),
        eq(links.destination, destination),
      ),
    )
    .where(and(eq(bindings.installationId, installation), isNull(bindings.suspendedAt)));
  if (!bound) return false;
  const [inserted] = await db
    .insert(events)
    .values({
      orgId: bound.orgId,
      provider: "github",
      connectionId: String(installation),
      delivery: projectPageDigest(["issue_comment", delivery]),
      actorId: "github",
      resourceId,
      origin: "remote",
      checkpoint: "comment-observed",
    })
    .onConflictDoNothing()
    .returning({ delivery: events.delivery });
  return !!inserted;
}
