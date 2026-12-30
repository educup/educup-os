import type { Database } from "@agenteschat/db";
import type { BoardIssue } from "../team-board-merge";
import { type AppPermissions, installationToken } from "./github-app";
import type { GitHubAppAccess } from "./github-call";
import { type Identity, projectApi, projectBinding, projectFailure } from "./github-projects-api";

/**
 * GitHub as a team board's passes use it (ADR 0325): always as the installed app, inside the organization the workspace
 * bound, for issues only. What a pass may touch is its caller's check; this file knows the calls.
 */

const ITEM = `id isArchived project{id}
 fieldValues(first:50){pageInfo{hasNextPage} nodes{... on ProjectV2ItemFieldSingleSelectValue{optionId field{... on ProjectV2FieldCommon{id}}} ... on ProjectV2ItemFieldIterationValue{iterationId field{... on ProjectV2FieldCommon{id}}} ... on ProjectV2ItemFieldDateValue{date field{... on ProjectV2FieldCommon{id}}}}}
 content{__typename ... on Issue{id number url title body state stateReason closedAt parent{id} comments(last:20){totalCount nodes{updatedAt}} author{... on User{id}} repository{id nameWithOwner}
  labels(first:50){pageInfo{hasNextPage} nodes{name}} assignees(first:20){pageInfo{hasNextPage} nodes{id login}}}}`;

export const teamBoardQueries = {
  Target: `query TeamTarget($owner:String!,$number:Int!,$repository:ID!,$assignees:[ID!]!){
    organization(login:$owner){projectV2(number:$number){id public}}
    node(id:$repository){... on Repository{id nameWithOwner isPrivate}}
    nodes(ids:$assignees){... on User{id login}}
  }`,
  // The search is GitHub's own filter for a project's cards: a board of hundreds of finished ones costs one page.
  Open: `query TeamOpen($owner:String!,$number:Int!,$cursor:String,$filter:String!){organization(login:$owner){projectV2(number:$number){id items(first:50,after:$cursor,query:$filter){pageInfo{hasNextPage endCursor} nodes{${ITEM}}}}}}`,
  Items: `query TeamItems($ids:[ID!]!){nodes(ids:$ids){... on ProjectV2Item{${ITEM}}}}`,
  Board: `query TeamBoard($owner:String!,$number:Int!){organization(login:$owner){projectV2(number:$number){id title public
 open:items(first:1,query:"is:issue is:open"){totalCount}
 fields(first:50){nodes{__typename ... on ProjectV2FieldCommon{id name dataType} ... on ProjectV2SingleSelectField{options{id name color}} ... on ProjectV2IterationField{configuration{iterations{id title startDate duration} completedIterations{id title startDate duration}}}}}}}}`,
  People: `query TeamPeople($id:ID!,$cursor:String){node(id:$id){... on Repository{assignableUsers(first:100,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id databaseId login name}}}}}`,
  Attach: `mutation TeamAttach($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id content{... on Issue{id}}}}}`,
  Fields: `mutation TeamField($input:UpdateProjectV2ItemFieldValueInput!){updateProjectV2ItemFieldValue(input:$input){projectV2Item{id}}}`,
  Labels: `query TeamLabels($ids:[ID!]!){nodes(ids:$ids){... on Repository{labels(first:100,orderBy:{field:NAME,direction:ASC}){nodes{name color}}}}}`,
  AddSub: `mutation TeamAddSub($parent:ID!,$child:ID!){addSubIssue(input:{issueId:$parent,subIssueId:$child,replaceParent:true}){subIssue{id}}}`,
  RemoveSub: `mutation TeamRemoveSub($parent:ID!,$child:ID!){removeSubIssue(input:{issueId:$parent,subIssueId:$child}){subIssue{id}}}`,
  Comments: `query TeamComments($id:ID!){node(id:$id){... on Issue{id comments(last:100){totalCount nodes{id url body createdAt updatedAt author{__typename login ... on User{id}}}}}}}`,
  Comment: `mutation TeamComment($issue:ID!,$body:String!){addComment(input:{subjectId:$issue,body:$body}){commentEdge{node{id url updatedAt}}}}`,
  EditComment: `mutation TeamEditComment($id:ID!,$body:String!){updateIssueComment(input:{id:$id,body:$body}){issueComment{id url updatedAt}}}`,
  DeleteComment: `mutation TeamDeleteComment($id:ID!){deleteIssueComment(input:{id:$id}){clientMutationId}}`,
  Clear: `mutation TeamClear($input:ClearProjectV2ItemFieldValueInput!){clearProjectV2ItemFieldValue(input:$input){projectV2Item{id}}}`,
} as const;

type RawItem = {
  id: string;
  isArchived: boolean;
  project?: { id: string };
  fieldValues: {
    pageInfo: { hasNextPage: boolean };
    nodes: ({
      optionId?: string | null;
      iterationId?: string | null;
      date?: string | null;
      field?: { id?: string };
    } | null)[];
  };
  content: {
    __typename: string;
    id: string;
    number: number;
    url: string;
    title: string;
    body: string;
    state: string;
    stateReason: string | null;
    closedAt?: string | null;
    parent?: { id: string } | null;
    comments?: { totalCount: number; nodes: ({ updatedAt: string } | null)[] };
    author: { id?: string } | null;
    repository: { id: string; nameWithOwner: string };
    labels: { pageInfo: { hasNextPage: boolean }; nodes: { name: string }[] };
    assignees: { pageInfo: { hasNextPage: boolean }; nodes: { id: string; login: string }[] };
  } | null;
} | null;

function issueOf(raw: RawItem, remoteProject: string): BoardIssue | null {
  const c = raw?.content;
  if (!raw || c?.__typename !== "Issue" || raw.project?.id !== remoteProject) return null;
  const { fieldValues: f } = raw;
  const chosen = (key: "optionId" | "iterationId" | "date") =>
    f.pageInfo.hasNextPage
      ? null
      : Object.fromEntries(f.nodes.flatMap((v) => (v?.field?.id && v[key] ? [[v.field.id, v[key]]] : [])));
  return {
    itemId: raw.id,
    archived: raw.isArchived,
    id: c.id,
    number: c.number,
    url: c.url,
    title: c.title,
    body: c.body,
    closed: c.state === "CLOSED",
    notPlanned: c.stateReason === "NOT_PLANNED" || c.stateReason === "DUPLICATE",
    repository: { id: c.repository.id, name: c.repository.nameWithOwner },
    author: c.author?.id ?? null,
    labels: c.labels.pageInfo.hasNextPage ? null : c.labels.nodes.map((l) => l.name),
    assignees: c.assignees.pageInfo.hasNextPage ? null : c.assignees.nodes,
    options: chosen("optionId"),
    iterations: chosen("iterationId"),
    dates: chosen("date"),
    parent: c.parent?.id ?? null,
    closedAt: c.closedAt ?? null,
    comments: `${c.comments?.totalCount ?? 0}:${
      c.comments?.nodes
        .map((n) => n?.updatedAt ?? "")
        .sort()
        .at(-1) ?? ""
    }`,
  };
}

/** GitHub said no to one issue (gone, moved, a value it won't take): that issue is skipped, never the whole board. */
export class IssueRefused extends Error {
  constructor(readonly status: number) {
    super("project.issue_refused");
  }
}

export interface IssueWrite {
  title?: string;
  body?: string;
  labels?: string[];
  assignees?: string[];
  state?: "open" | "closed";
  state_reason?: "completed" | "not_planned" | "reopened";
}
export type WrittenIssue = {
  node_id: string;
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  created_at: string;
  assignees: { node_id: string }[];
};
export type BoardField = {
  id: string;
  name: string;
  dataType: string;
  options: { id: string; name: string; color?: string }[];
  /** Its iterations, the finished ones too. */
  iterations: { id: string; title: string; startDate: string; duration: number }[];
};

export interface BoardComment {
  id: string;
  url: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  /** Null: a deleted account. `id` is a person's, `app` GitHub's own mark of a bot. */
  author: { login: string; id: string | null; app: boolean } | null;
}
type WrittenComment = { id: string; url: string; updatedAt: string };

const READ: AppPermissions = { organization_projects: "read", issues: "read" };
const WRITE: AppPermissions = { organization_projects: "write", issues: "read" };

export function teamGithub(db: Database, access: GitHubAppAccess, who: Identity) {
  const call = projectApi(db, access, who);

  async function rest<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
    const binding = await projectBinding(db, who);
    const app = access.app();
    if (!app) throw Error("project.denied");
    const token = await installationToken(app, access.http, { db, orgId: who.orgId }, binding.installationId, {
      issues: method === "GET" ? "read" : "write",
    });
    if (!token) throw Error("project.denied");
    const res = await access.http.fetch(new URL(path, access.http.apiUrl), {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "agenteschat",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if ([404, 410, 422].includes(res.status)) throw new IssueRefused(res.status);
    if (!res.ok) throw projectFailure(res);
    return (await res.json()) as T;
  }

  /** GitHub's own rule for one comment (locked, gone, blocked) skips that comment, never the board. */
  const comment = async <T>(query: string, variables: Record<string, unknown>) => {
    try {
      return await call<T>(query, variables, { issues: "write" });
    } catch (error) {
      throw error instanceof Error && error.message === "project.unconfirmed" ? new IssueRefused(422) : error;
    }
  };
  const written = (value: WrittenComment | null | undefined) => {
    if (!value?.id) throw new IssueRefused(422);
    return value;
  };

  const issues = (repo: string) => {
    if (!/^[-\w]+\/[-.\w]+$/.test(repo)) throw Error("project.denied");
    return `/repos/${repo}/issues`;
  };

  return {
    /** The repository may have been renamed, transferred or made public since the board was connected. */
    async verifyTarget(
      number: number,
      projectId: string,
      repo: { id: string; name: string },
      assignees: Map<string, string>,
    ) {
      const data = await call<{
        organization?: { projectV2?: { id: string; public: boolean } | null } | null;
        node?: { id: string; nameWithOwner: string; isPrivate: boolean } | null;
        nodes?: ({ id: string; login: string } | null)[];
      }>(teamBoardQueries.Target, { number, repository: repo.id, assignees: [...assignees.keys()] }, READ);
      const project = data.organization?.projectV2;
      if (
        project?.id !== projectId ||
        project.public !== false ||
        data.node?.id !== repo.id ||
        data.node.nameWithOwner !== repo.name ||
        data.node.isPrivate !== true
      )
        throw new IssueRefused(403);
      // REST takes a login. A rename can leave the old one in the hands of a different person.
      for (const [id, login] of assignees) {
        if (!data.nodes?.some((node) => node?.id === id && node.login === login)) throw new IssueRefused(422);
      }
    },
    /** A page of the project's cards that match GitHub's own filter. */
    async find(filter: string, number: number, remoteProject: string, cursor?: string) {
      const data = await call<{
        organization: {
          projectV2: {
            id: string;
            items: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawItem[] };
          };
        };
      }>(teamBoardQueries.Open, { number, cursor: cursor ?? null, filter }, READ);
      const board = data.organization?.projectV2;
      if (board?.id !== remoteProject) throw Error("project.denied");
      const { pageInfo, nodes } = board.items;
      if (pageInfo.hasNextPage && !pageInfo.endCursor) throw Error("project.cursor");
      return {
        issues: nodes.flatMap((n) => issueOf(n, remoteProject) ?? []),
        next: pageInfo.hasNextPage ? (pageInfo.endCursor ?? undefined) : undefined,
      };
    },
    async items(ids: string[], remoteProject: string) {
      const data = await call<{ nodes: RawItem[] }>(teamBoardQueries.Items, { ids }, READ);
      return data.nodes.flatMap((n) => issueOf(n, remoteProject) ?? []);
    },
    async board(number: number) {
      const data = await call<{
        organization: {
          projectV2: {
            id: string;
            title: string;
            public: boolean;
            open: { totalCount: number };
            fields: {
              nodes: (
                | (Omit<BoardField, "options" | "iterations"> & {
                    options?: BoardField["options"];
                    configuration?: {
                      iterations: BoardField["iterations"];
                      completedIterations?: BoardField["iterations"];
                    };
                  })
                | null
              )[];
            };
          } | null;
        };
      }>(teamBoardQueries.Board, { number }, READ);
      const p = data.organization?.projectV2;
      if (!p) throw Error("project.denied");
      const fields: BoardField[] = p.fields.nodes.flatMap((f) =>
        f?.id
          ? [
              {
                id: f.id,
                name: f.name,
                dataType: f.dataType,
                options: f.options ?? [],
                iterations: [...(f.configuration?.completedIterations ?? []), ...(f.configuration?.iterations ?? [])],
              },
            ]
          : [],
      );
      return { id: p.id, title: p.title, public: p.public, open: p.open.totalCount, fields };
    },
    /** Who can be assigned in a repository, up to 300. */
    async people(repositoryId: string) {
      type Person = { id: string; databaseId: number; login: string; name: string | null };
      const out: Person[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 3; page++) {
        const data: {
          node: {
            assignableUsers: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Person[] };
          } | null;
        } = await call(teamBoardQueries.People, { id: repositoryId, cursor }, READ);
        const list = data.node?.assignableUsers;
        if (!list) break;
        out.push(...list.nodes);
        if (!list.pageInfo.hasNextPage) break;
        cursor = list.pageInfo.endCursor;
      }
      return out;
    },
    create: (repo: string, issue: IssueWrite & { title: string }) => rest<WrittenIssue>("POST", issues(repo), issue),
    update: (repo: string, number: number, change: IssueWrite) =>
      rest<WrittenIssue>("PATCH", `${issues(repo)}/${number}`, change),
    /** The app's own newest issues of a repository: how one whose answer never came is found again. */
    async mine(repo: string, since: string) {
      const slug = access.app()?.slug;
      if (!slug) return [];
      const query = new URLSearchParams({
        creator: `${slug}[bot]`,
        state: "all",
        sort: "created",
        direction: "desc",
        per_page: "50",
      });
      const list = await rest<WrittenIssue[]>("GET", `${issues(repo)}?${query}`);
      return list.filter((i) => Date.parse(i.created_at) >= Date.parse(since) - 60_000);
    },
    /** Puts an issue on the project; one already there answers with its own card. */
    async attach(remoteProject: string, issueId: string) {
      const data = await call<{ addProjectV2ItemById: { item: { id: string; content: { id: string } } } }>(
        teamBoardQueries.Attach,
        { project: remoteProject, content: issueId },
        WRITE,
      );
      const item = data.addProjectV2ItemById?.item;
      if (!item?.id || item.content?.id !== issueId) throw Error("project.unconfirmed");
      return item.id;
    },
    async setField(
      remoteProject: string,
      itemId: string,
      fieldId: string,
      value: { singleSelectOptionId: string } | { iterationId: string } | { date: string },
    ) {
      const data = await call<{ updateProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(
        teamBoardQueries.Fields,
        { input: { projectId: remoteProject, itemId, fieldId, value } },
        WRITE,
      );
      if (data.updateProjectV2ItemFieldValue?.projectV2Item?.id !== itemId) throw Error("project.unconfirmed");
    },
    /** The labels the repositories have, each once. */
    async labels(repositoryIds: string[]) {
      const data = await call<{ nodes: ({ labels?: { nodes: { name: string; color: string }[] } } | null)[] }>(
        teamBoardQueries.Labels,
        { ids: repositoryIds },
        READ,
      );
      const found = new Map<string, { name: string; color: string }>();
      for (const l of data.nodes.flatMap((n) => n?.labels?.nodes ?? []))
        if (!found.has(l.name.toLowerCase())) found.set(l.name.toLowerCase(), l);
      return [...found.values()];
    },
    /** Puts an issue under another one, or takes it from under `was`. GitHub refuses a loop or too deep a tree. */
    async setParent(issueId: string, parent: string | null, was: string | null) {
      const at = parent ?? was;
      if (!at) return;
      const data = await call<Record<string, { subIssue: { id: string } | null } | undefined>>(
        parent ? teamBoardQueries.AddSub : teamBoardQueries.RemoveSub,
        { parent: at, child: issueId },
        { issues: "write" },
      ).catch((error) => {
        // Said without a reason: a rule of GitHub's for this issue, never the board's.
        throw error instanceof Error && error.message === "project.unconfirmed" ? new IssueRefused(422) : error;
      });
      if (data[parent ? "addSubIssue" : "removeSubIssue"]?.subIssue?.id !== issueId) throw new IssueRefused(422);
    },
    /** The newest hundred comments of an issue, oldest first. `complete`: there are no older ones. */
    async comments(issueId: string) {
      const data = await call<{
        node: {
          comments: {
            totalCount: number;
            nodes: (
              | (Omit<BoardComment, "author"> & { author: { __typename: string; login: string; id?: string } | null })
              | null
            )[];
          };
        } | null;
      }>(teamBoardQueries.Comments, { id: issueId }, READ);
      const list = data.node?.comments;
      if (!list) throw new IssueRefused(404);
      const found = list.nodes.flatMap((n): BoardComment[] =>
        n?.id
          ? [
              {
                ...n,
                author: n.author && {
                  login: n.author.login,
                  id: n.author.id ?? null,
                  app: n.author.__typename === "Bot",
                },
              },
            ]
          : [],
      );
      return { comments: found, complete: list.totalCount <= found.length };
    },
    async addComment(issue: string, body: string) {
      const data = await comment<{ addComment: { commentEdge: { node: WrittenComment } } }>(teamBoardQueries.Comment, {
        issue,
        body,
      });
      return written(data.addComment?.commentEdge?.node);
    },
    async editComment(id: string, body: string) {
      const data = await comment<{ updateIssueComment: { issueComment: WrittenComment } }>(
        teamBoardQueries.EditComment,
        { id, body },
      );
      return written(data.updateIssueComment?.issueComment);
    },
    async deleteComment(id: string) {
      await comment(teamBoardQueries.DeleteComment, { id });
    },
    async clearField(remoteProject: string, itemId: string, fieldId: string) {
      const data = await call<{ clearProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(
        teamBoardQueries.Clear,
        { input: { projectId: remoteProject, itemId, fieldId } },
        WRITE,
      );
      if (data.clearProjectV2ItemFieldValue?.projectV2Item?.id !== itemId) throw Error("project.unconfirmed");
    },
  };
}
export type TeamGithub = ReturnType<typeof teamGithub>;
