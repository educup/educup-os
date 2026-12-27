import type { Database } from "@agenteschat/db";
import type { TitleProvider } from "../project-reconcile";
import type { ProjectContext } from "../project-sync";
import type { Fields, ProjectMappings } from "../project-sync-fields";
import { identities, identityIds, projectMembers, relationTarget } from "../project-sync-relations";
import type { projectApi } from "./github-projects-api";

type Call = ReturnType<typeof projectApi>;
type Change = Parameters<NonNullable<TitleProvider["setFields"]>>[1];
type Users = {
  nodes: ({ id: string; databaseId: number | null } | null)[];
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
};
const writable = { issues: "write" } as const;

async function assignable(call: Call, repo: string, requested: string[]) {
  const found = new Map<string, string>();
  let after: string | null = null;
  for (let page = 0; page < 50 && found.size < requested.length; page++) {
    const result: { node?: { id: string; visibility: string; assignableUsers?: Users } } = await call(
      "query ProjectAssignable($repo:ID!,$after:String){node(id:$repo){... on Repository{id visibility assignableUsers(first:100,after:$after){nodes{id databaseId} pageInfo{hasNextPage endCursor}}}}}",
      { repo, after },
    );
    const users = result.node?.assignableUsers;
    if (result.node?.id !== repo || result.node.visibility !== "PUBLIC" || !users) throw Error("project.denied");
    for (const user of users.nodes)
      if (user?.id && requested.includes(String(user.databaseId))) found.set(String(user.databaseId), user.id);
    if (!users.pageInfo.hasNextPage) break;
    if (!users.pageInfo.endCursor || users.pageInfo.endCursor === after) throw Error("project.cursor");
    after = users.pageInfo.endCursor;
  }
  if (found.size !== requested.length) throw Error("project.denied");
  return [...found.values()];
}

/** Verify all identities and both parents before the first write. All remote updates use deltas rather than
 * replacing a list, including when other GitHub users have no workspace identity. */
export async function prepareRelations(
  db: Database,
  call: Call,
  ctx: ProjectContext,
  change: Change,
  fresh: Fields,
  m: ProjectMappings,
  selected: ReadonlySet<string>,
  active: () => Promise<boolean>,
) {
  const { assigneeIds, parent } = change.values;
  const writes: Array<() => Promise<void>> = [];
  if (assigneeIds === undefined && parent === undefined) return writes;
  if (
    !change.destination ||
    !selected.has(change.destination) ||
    !change.projectId ||
    fresh.canEditRelations !== "true"
  )
    throw Error("project.denied");
  if (assigneeIds !== undefined) {
    if (
      m.assignees !== "both" ||
      !assigneeIds ||
      fresh.peopleComplete !== "true" ||
      !fresh.assigneeIds ||
      !fresh.assigneeNodes
    )
      throw Error("project.denied");
    const desired = identityIds(assigneeIds),
      current = identityIds(fresh.assigneeIds);
    const remove = current.filter((id) => !desired.includes(id)),
      add = desired.filter((id) => !current.includes(id));
    const changed = [...remove, ...add];
    const members = await projectMembers(db, ctx.orgId, changed);
    if (members.length !== changed.length) throw Error("project.denied");
    const existing = new Map<string, string>(JSON.parse(fresh.assigneeNodes));
    const erased = remove.map((id) => existing.get(id));
    if (erased.some((id) => !id)) throw Error("project.denied");
    const added = await assignable(call, change.destination, add);
    for (const [op, ids, after] of [
      ["Remove", erased, current.filter((id) => !remove.includes(id))],
      ["Add", added, desired],
    ] as const) {
      if (!ids.length) continue;
      writes.push(async () => {
        const checked = await projectMembers(db, ctx.orgId, changed);
        if (!(await active()) || members.some((m) => !checked.some((p) => p.id === m.id && p.external === m.external)))
          throw Error("project.stale");
        const result = await call<{ saved?: { assignable?: { id: string; assignees?: Users } } }>(
          `mutation Project${op}Assignees($input:${op}Assignees${op === "Add" ? "To" : "From"}AssignableInput!){saved:${op === "Add" ? "addAssigneesTo" : "removeAssigneesFrom"}Assignable(input:$input){assignable{... on Issue{id assignees(first:100){nodes{id databaseId} pageInfo{hasNextPage}}}}}}`,
          { input: { assignableId: change.resource, assigneeIds: ids, clientMutationId: change.delivery + "-" + op } },
          writable,
        );
        const saved = result.saved?.assignable;
        if (
          saved?.id !== change.resource ||
          saved.assignees?.pageInfo.hasNextPage !== false ||
          identities(saved.assignees.nodes.map((row) => String(row?.databaseId))) !== identities(after)
        )
          throw Error("project.unconfirmed");
      });
    }
  }
  if (parent !== undefined) {
    if (m.parent !== "both" || fresh.parent === undefined || parent === change.resource || (!parent && !fresh.parent))
      throw Error("project.denied");
    const scope = { projectId: change.projectId, destinations: [...selected] };
    for (const resource of new Set([fresh.parent, parent])) {
      if (!resource) continue;
      const target = await relationTarget(db, ctx, scope, { resource });
      if (!target || (fresh.parent === resource && target.destination !== fresh.parentDestination))
        throw Error("project.denied");
      const read = await call<{
        node?: {
          id: string;
          project?: { id: string; public: boolean };
          content?: {
            id: string;
            viewerCanUpdate: boolean;
            locked: boolean;
            repository: { id: string; visibility: string };
          };
        };
      }>(
        "query ProjectParent($card:ID!){node(id:$card){... on ProjectV2Item{id project{id public} content{... on Issue{id viewerCanUpdate locked repository{id visibility}}}}}}",
        { card: target.item },
      );
      const card = read.node,
        issue = card?.content;
      if (
        card?.id !== target.item ||
        card.project?.id !== ctx.remoteProject ||
        card.project.public !== true ||
        issue?.id !== resource ||
        issue.repository?.id !== target.destination ||
        issue.repository.visibility !== "PUBLIC" ||
        issue.viewerCanUpdate !== true ||
        issue.locked !== false
      )
        throw Error("project.denied");
    }
    const issueId = parent ?? fresh.parent;
    writes.push(async () => {
      if (!(await active())) throw Error("project.denied");
      const action = parent ? "Add" : "Remove";
      const result = await call<{
        saved?: { issue?: { id: string }; subIssue?: { id: string; parent: { id: string } | null } };
      }>(
        `mutation Project${action}Child($input:${action}SubIssueInput!){saved:${parent ? "add" : "remove"}SubIssue(input:$input){issue{id} subIssue{id parent{id}}}}`,
        {
          input: {
            issueId,
            subIssueId: change.resource,
            ...(parent ? { replaceParent: !!fresh.parent } : {}),
            clientMutationId: change.delivery + "-parent",
          },
        },
        writable,
      );
      const saved = result.saved;
      if (
        saved?.issue?.id !== issueId ||
        saved?.subIssue?.id !== change.resource ||
        (parent ? saved.subIssue.parent?.id !== parent : saved.subIssue.parent !== null)
      )
        throw Error("project.unconfirmed");
    });
  }
  return writes;
}
