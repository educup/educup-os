import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { authenticateExternalAgent, createExternalAgent, drainOutbox, readInbox } from "../src";
import { openPersonAgentDm } from "../src/dms";
import { setExternalConsultationPolicy } from "../src/external-agents/consultation-policy";
import { askWorkspaceAgent } from "../src/external-agents/consultations";
import { authorizeGitHubPreview, beginGitHubPreview } from "../src/git/github-preview-grants";
import { setAgentRepositories } from "../src/git/repos";
import { githubSyncByTask } from "../src/github-task-matches";
import { idRef } from "../src/id-refs";
import { deleteIssue } from "../src/issue-deletion";
import { listIssueProjects } from "../src/issue-projects";
import { listIssueSprints, saveIssueSprints } from "../src/issue-sprints";
import { createIssueToolSource } from "../src/issue-tools";
import {
  createIssue,
  getIssue,
  listIssues,
  setCriterion,
  setIssueAudience,
  setWorkIssueState,
  updateIssue,
} from "../src/issues";
import { deleteMessage } from "../src/message-deletion";
import { postPersonMessage } from "../src/messages";
import { wakeProjectSync } from "../src/project-sync-worker";
import { ensureTaskConversation } from "../src/task-conversation";
import { boardsMissingReaders } from "../src/team-board";
import {
  connectTeamBoard,
  manageTeamBoard,
  matchTeamBoard,
  planTeamBoard,
  type TeamBoardChoice,
  teamBoardStatus,
  teamDescriptions,
} from "../src/team-board-connect";
import { issueBody } from "../src/team-board-merge";
import {
  getAgentTaskDelegation,
  listTeamBoardAgents,
  setAgentTaskDelegation,
  setTeamBoardAgent,
  TASK_ACTIONS,
  type TaskAction,
} from "../src/team-board-policies";
import { runTeamBoards } from "../src/team-board-sync";
import { getThread } from "../src/threads";
import { grantScopes, toolDenyScope } from "../src/tools/scopes";
import { addMember, setup } from "./fixtures";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

type RemoteComment = {
  id: string;
  issue: string;
  body: string;
  by: string | null;
  createdAt: string;
  updatedAt: string;
};
type Remote = {
  id: string;
  number: number;
  repo: string;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED";
  stateReason: string | null;
  labels: string[];
  assignees: string[];
  createdAt: string;
  closedAt?: string;
  parent?: string;
};
const REPOS = [
  { id: "R-api", name: "acme/api", private: true },
  { id: "R-web", name: "acme/web", private: true },
  { id: "R-open", name: "acme/open", private: false },
];
const USERS = [
  { id: "U-ana", databaseId: 42, login: "ana-dev", name: "Ana" },
  { id: "U-bia", databaseId: 43, login: "bia-dev", name: null },
];
const STATUS = [
  ["Backlog", "GRAY"],
  ["Blocked", "RED"],
  ["Todo", "BLUE"],
  ["In Progress", "YELLOW"],
  ["Done", "PURPLE"],
].map(([name = "", color]) => ({ id: `s-${name}`, name, color }));
const PRIORITY = ["Low", "Medium", "Hight", "Maximum"].map((name) => ({ id: `p-${name}`, name, color: "RED" }));
const AREA = ["App", "Web"].map((name) => ({ id: `a-${name}`, name, color: "BLUE" }));

/** GitHub as the engine sees it: issues, one project and its cards, kept in memory. */
function fakeGithub() {
  const issues: Remote[] = [];
  const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  /** The Sprint field as its settings have it: finished ones apart, as GitHub answers them. */
  const sprints = {
    finished: [
      { id: "old", title: "Sprint 1", startDate: "2020-01-06", duration: 7 },
      { id: "past", title: "Sprint 2", startDate: days(-8), duration: 7 },
    ],
    active: [
      { id: "now", title: "Sprint 3", startDate: days(-1), duration: 7 },
      { id: "soon", title: "Sprint 4", startDate: days(6), duration: 7 },
    ],
  };
  const cards = new Map<string, { issue: string; fields: Record<string, string>; archived?: boolean }>();
  const calls: string[] = [];
  const comments: RemoteComment[] = [];
  let made = 0;
  /** `by`: a login, "acme-os" for the app itself. */
  const say = (issue: string, body: string, by = "bia-dev", at = new Date()) => {
    const stamp = new Date(at.getTime() + made++).toISOString();
    const comment = { id: `K${made}`, issue, body, by, createdAt: stamp, updatedAt: stamp };
    comments.push(comment);
    return comment;
  };
  const spoken = (c: RemoteComment) => ({
    ...c,
    url: `https://github.com/acme/api/issues/1#issuecomment-${c.id}`,
    author: c.by && {
      __typename: c.by === "acme-os" ? "Bot" : "User",
      login: c.by,
      ...(c.by === "acme-os" ? {} : { id: USERS.find((u) => u.login === c.by)?.id ?? `U-${c.by}` }),
    },
  });
  const state = {
    /** GitHub makes the next comment and its answer never arrives. */
    dropComment: false,
    /** The issue takes no comments. */
    locked: false,
    /** The answer of the next "create an issue" never arrives, though GitHub made it. */
    dropCreate: false,
    publicRepository: false,
    onTarget: undefined as (() => Promise<void>) | undefined,
    onAttach: undefined as (() => Promise<void>) | undefined,
    renamedAccount: "",
    refuse: null as number | null,
    /** GitHub takes no sub-issue. */
    flat: false,
    down: false,
    unreadable: [] as string[],
    unassignable: [] as string[],
    onOpen: undefined as (() => Promise<void>) | undefined,
  };
  const add = (over: Partial<Remote> & { fields?: Record<string, string> } = {}) => {
    const number = issues.length + 1;
    const { fields = {}, ...rest } = over;
    const issue: Remote = {
      id: `I${number}`,
      number,
      repo: "acme/api",
      title: `Issue ${number}`,
      body: "",
      state: "OPEN",
      stateReason: null,
      labels: [],
      assignees: [],
      createdAt: new Date().toISOString(),
      ...rest,
    };
    issues.push(issue);
    cards.set(`C${number}`, { issue: issue.id, fields });
    return issue;
  };
  const rest = (i: Remote) => ({
    node_id: i.id,
    number: i.number,
    html_url: `https://github.com/${i.repo}/issues/${i.number}`,
    title: i.title,
    body: i.body,
    created_at: i.createdAt,
    assignees: i.assignees.map((login) => ({ node_id: USERS.find((u) => u.login === login)?.id })),
  });
  const item = (id: string) => {
    const card = cards.get(id);
    const i = card && issues.find((x) => x.id === card.issue);
    if (!card || !i) return null;
    const done = { hasNextPage: false };
    return {
      id,
      isArchived: !!card.archived,
      project: { id: "P" },
      fieldValues: {
        pageInfo: done,
        nodes: [
          {},
          ...Object.entries(card.fields).map(([f, id]) => ({
            [f === "F-sprint" ? "iterationId" : f === "F-deadline" ? "date" : "optionId"]: id,
            field: { id: f },
          })),
        ],
      },
      content: {
        __typename: "Issue",
        id: i.id,
        number: i.number,
        url: rest(i).html_url,
        title: i.title,
        body: i.body,
        state: i.state,
        stateReason: i.stateReason,
        closedAt: i.closedAt ?? null,
        parent: i.parent ? { id: i.parent } : null,
        comments: {
          totalCount: comments.filter((c) => c.issue === i.id).length,
          nodes: comments.filter((c) => c.issue === i.id),
        },
        author: { id: "U-ana" },
        repository: { id: REPOS.find((r) => r.name === i.repo)?.id, nameWithOwner: i.repo },
        labels: { pageInfo: done, nodes: i.labels.map((name) => ({ name })) },
        assignees: { pageInfo: done, nodes: USERS.filter((u) => i.assignees.includes(u.login)) },
      },
    };
  };
  const repoRow = (r: (typeof REPOS)[number]) => ({
    node_id: r.id,
    full_name: r.name,
    visibility: r.private ? "private" : "public",
    archived: false,
    has_issues: true,
    owner: { login: "acme" },
  });
  const board = {
    id: "P",
    title: "Work",
    public: false,
    open: { totalCount: 1 },
    fields: {
      nodes: [
        { id: "F-title", name: "Title", dataType: "TITLE" },
        { id: "F-status", name: "Status", dataType: "SINGLE_SELECT", options: STATUS },
        { id: "F-priority", name: "Priority", dataType: "SINGLE_SELECT", options: PRIORITY },
        { id: "F-area", name: "Area", dataType: "SINGLE_SELECT", options: AREA },
        { id: "F-deadline", name: "Deadline", dataType: "DATE" },
        {
          id: "F-sprint",
          name: "Sprint",
          dataType: "ITERATION",
          configuration: {
            get iterations() {
              return sprints.active;
            },
            get completedIterations() {
              return sprints.finished;
            },
          },
        },
      ],
    },
  };
  const http = {
    apiUrl: "https://api.github.test",
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = new URL(String(input));
        const { pathname: path } = url;
        const body = init?.body && !path.includes("oauth") ? JSON.parse(String(init.body)) : {};
        if (path.endsWith("/login/oauth/access_token")) return Response.json({ access_token: "reader" });
        if (path.endsWith("/access_tokens"))
          return Response.json({ token: "app", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
        if (path === "/user") return Response.json({ id: 42, login: "ana-dev" });
        if (path === "/installation/repositories")
          return Response.json({ total_count: REPOS.length, repositories: REPOS.map(repoRow) });
        if (path === "/user/installations/11/repositories")
          return Response.json({ repositories: REPOS.filter((r) => !state.unreadable.includes(r.id)).map(repoRow) });
        if (state.down) return new Response("", { status: 502 });
        const rested = /^\/repos\/([^/]+\/[^/]+)\/issues(?:\/(\d+))?$/.exec(path);
        if (rested) {
          const [, repo = "", number] = rested;
          const method = init?.method ?? "GET";
          calls.push(`${method} ${repo}${number ? `#${number}` : ""}`);
          if (method === "GET") return Response.json(issues.filter((i) => i.repo === repo).map(rest));
          if (state.refuse) return new Response("{}", { status: state.refuse });
          const allowed = (body.assignees as string[] | undefined)?.filter((a) => !state.unassignable.includes(a));
          if (method === "POST") {
            const made = add({ ...body, repo, assignees: allowed ?? [] });
            cards.delete(`C${made.number}`);
            if (state.dropCreate) {
              state.dropCreate = false;
              throw new DOMException("timeout", "TimeoutError");
            }
            return Response.json(rest(made), { status: 201 });
          }
          const target = issues.find((i) => i.number === Number(number));
          if (!target) return new Response("{}", { status: 404 });
          const { state: open, state_reason: reason, ...fields } = body;
          Object.assign(target, fields, allowed ? { assignees: allowed } : {});
          if (open) Object.assign(target, { state: open.toUpperCase(), stateReason: String(reason).toUpperCase() });
          return Response.json(rest(target));
        }
        const { query, variables: v } = body as { query: string; variables: Record<string, any> };
        const op = /^(?:query|mutation) (\w+)/.exec(query)?.[1];
        calls.push(op ?? "?");
        const data = (d: unknown) => Response.json({ data: d });
        switch (op) {
          case "Fields":
            return data({ organization: { projectV2: { id: "P", public: false, fields: { nodes: [] } } } });
          case "PrivateRepositories":
            return data({
              nodes: REPOS.filter((r) => v.ids.includes(r.id)).map((r) => ({ id: r.id, nameWithOwner: r.name })),
            });
          case "TeamBoard":
            return data({ organization: { projectV2: board } });
          case "TeamTarget": {
            await state.onTarget?.();
            const repo = REPOS.find((r) => r.id === v.repository);
            return data({
              nodes: USERS.filter((u) => v.assignees.includes(u.id)).map((u) =>
                u.id === state.renamedAccount ? { ...u, login: "renamed" } : u,
              ),
              organization: { projectV2: { id: board.id, public: board.public } },
              node: repo
                ? { id: repo.id, nameWithOwner: repo.name, isPrivate: repo.private && !state.publicRepository }
                : null,
            });
          }
          case "TeamPeople":
            return data({ node: { assignableUsers: { pageInfo: { hasNextPage: false }, nodes: USERS } } });
          case "TeamOpen": {
            const open = [...cards.keys()].filter(
              (id) =>
                !cards.get(id)?.archived &&
                (v.filter === "is:issue is:open"
                  ? item(id)?.content.state === "OPEN"
                  : v.filter === "is:issue is:closed sprint:@current,@previous" &&
                    item(id)?.content.state === "CLOSED" &&
                    ["now", "past"].includes(cards.get(id)?.fields["F-sprint"] ?? "")),
            );
            const at = Number(v.cursor ?? 0);
            const page = { hasNextPage: at + 2 < open.length, endCursor: String(at + 2) };
            const nodes = open.slice(at, at + 2).map(item);
            await state.onOpen?.();
            return data({ organization: { projectV2: { id: "P", items: { pageInfo: page, nodes } } } });
          }
          case "TeamItems":
            return data({ nodes: v.ids.map(item) });
          case "TeamAttach": {
            const has = [...cards].find(([, c]) => c.issue === v.content)?.[0];
            const id = has ?? `C-${v.content}`;
            // The project's own workflow: what is added starts in Todo.
            if (!has) cards.set(id, { issue: v.content, fields: { "F-status": "s-Todo" } });
            await state.onAttach?.();
            return data({ addProjectV2ItemById: { item: { id, content: { id: v.content } } } });
          }
          case "TeamField": {
            const { itemId, fieldId, value } = v.input;
            const card = cards.get(itemId);
            if (card) card.fields[fieldId] = value.singleSelectOptionId ?? value.iterationId ?? value.date;
            return data({ updateProjectV2ItemFieldValue: { projectV2Item: { id: itemId } } });
          }
          case "TeamLabels":
            return data({ nodes: v.ids.map(() => ({ labels: { nodes: [{ name: "Bug", color: "D73A4A" }] } })) });
          case "TeamAddSub":
          case "TeamRemoveSub": {
            const child = issues.find((i) => i.id === v.child);
            if (!child || state.flat) return Response.json({ errors: [{ message: "no" }] });
            child.parent = op === "TeamAddSub" ? v.parent : undefined;
            return data({ [op === "TeamAddSub" ? "addSubIssue" : "removeSubIssue"]: { subIssue: { id: v.child } } });
          }
          case "TeamComments": {
            const list = comments.filter((c) => c.issue === v.id);
            return data({ node: { id: v.id, comments: { totalCount: list.length, nodes: list.map(spoken) } } });
          }
          case "TeamComment": {
            if (state.locked) return Response.json({ errors: [{ message: "locked" }] });
            const node = spoken(say(v.issue, v.body, "acme-os"));
            if (state.dropComment) {
              state.dropComment = false;
              throw new DOMException("timeout", "TimeoutError");
            }
            return data({ addComment: { commentEdge: { node } } });
          }
          case "TeamEditComment": {
            const found = comments.find((c) => c.id === v.id);
            if (!found) return Response.json({ errors: [{ message: "gone" }] });
            Object.assign(found, { body: v.body, updatedAt: new Date(Date.now() + made++).toISOString() });
            return data({ updateIssueComment: { issueComment: spoken(found) } });
          }
          case "TeamDeleteComment": {
            const at = comments.findIndex((c) => c.id === v.id);
            if (at < 0) return Response.json({ errors: [{ message: "gone" }] });
            comments.splice(at, 1);
            return data({ deleteIssueComment: { clientMutationId: null } });
          }
          case "TeamClear": {
            delete cards.get(v.input.itemId)?.fields[v.input.fieldId];
            return data({ clearProjectV2ItemFieldValue: { projectV2Item: { id: v.input.itemId } } });
          }
        }
        throw Error(`unexpected ${op ?? path}`);
      },
      { preconnect: () => {} },
    ) as typeof fetch,
  };
  const cardOf = (issue: Remote) => [...cards.values()].find((c) => c.issue === issue.id);
  return { issues, cards, calls, state, add, http, cardOf, sprints, board, comments, say };
}

let f: Awaited<ReturnType<typeof setup>>;
afterEach(() => f?.close());

async function board(options: { connect?: boolean } = {}) {
  f = await setup();
  const { db, pubsub, keyWrapper: wrapper } = f;
  const orgId = f.org.id;
  const ana = f.owner.id;
  const bia = await addMember(db, orgId, "member", "bia");
  const eva = await addMember(db, orgId, "member", "eva");
  const [role] = await db
    .insert(schema.orgRoles)
    .values({ orgId, name: "Dev", kind: "custom", permissions: [], position: 5 })
    .returning();
  const roleId = role?.id as string;
  await db.insert(schema.organizationMemberRoles).values([
    { orgId, userId: ana, roleId },
    { orgId, userId: bia.id, roleId },
  ]);
  const stamp = { createdAt: new Date(), updatedAt: new Date() };
  await db
    .insert(schema.accounts)
    .values({ id: crypto.randomUUID(), accountId: "42", providerId: "github", userId: ana, ...stamp });
  await db.insert(schema.githubAppInstallations).values({
    orgId,
    installationId: 11,
    accountLogin: "acme",
    accountType: "Organization",
    createdByUserId: ana,
  });
  const projectId = crypto.randomUUID();
  await db.insert(schema.issueProjects).values({ orgId, id: projectId, name: "Product" });
  const gh = fakeGithub();
  const app = () => ({ appId: "12", clientId: "app", clientSecret: "secret", slug: "acme-os", privateKey: pem });
  const access = { app, http: gh.http } as never;
  const nonce = await beginGitHubPreview(db, orgId, ana, true);
  await authorizeGitHubPreview(
    { db, wrapper, http: gh.http },
    { clientId: "app", clientSecret: "secret" },
    orgId,
    ana,
    "code",
    nonce ?? "",
  );
  const deps = { db, access, wrapper, pubsub };
  const who = { orgId, projectId, actorId: ana };
  const remote = { installation: "11", number: 7 };
  const choose = async (over: Partial<TeamBoardChoice> = {}): Promise<TeamBoardChoice> => {
    const plan = await planTeamBoard(deps, who, remote);
    return {
      remoteProject: plan.remoteProject,
      audience: { roleIds: [roleId], userIds: [] },
      repositories: plan.repositories.map((r) => r.id),
      defaultRepository: "R-api",
      statuses: Object.fromEntries(
        plan.statuses.map((s) => [s.id, s.columnId ? { columnId: s.columnId } : { stage: s.stage }]),
      ),
      priorities: Object.fromEntries(plan.priorities.map((p) => [p.id, p.priority])),
      people: { [ana]: "U-ana", [bia.id]: "U-bia" },
      ...over,
    };
  };
  const connect = async (over: Partial<TeamBoardChoice> = {}) =>
    connectTeamBoard(deps, who, remote, await choose(over));
  /** A pass now, whatever its date. */
  const pass = async () => {
    await db.update(schema.projectIntegrations).set({ nextSync: new Date(0), failures: 0 });
    await db.update(schema.projectSyncEvents).set({ retryAt: null });
    return runTeamBoards({ db, access, pubsub, settleMs: 0 });
  };
  if (options.connect !== false) await connect();
  const person = (userId: string) => ({ type: "person" as const, userId });
  const tasks = (userId = ana) => listIssues(db, person(userId), orgId, { projectId });
  const named = async (title: string) => {
    const [row] = await db.select().from(schema.issues).where(eq(schema.issues.title, title));
    if (!row) throw Error(`no task ${title}`);
    return getIssue(db, person(ana), orgId, { id: row.id });
  };
  const column = async (name: string | null, stage?: string) => {
    const all = await db.select().from(schema.issueColumns).where(eq(schema.issueColumns.orgId, orgId));
    return all.find((c) => c.name === name && (!stage || c.stage === stage))?.id as string;
  };
  const make = (title: string, over: object = {}, userId = ana) =>
    createIssue({ db, pubsub }, person(userId), orgId, { title, projectId, ...over });
  const edit = (id: string, patch: object, userId = ana) =>
    updateIssue({ db, pubsub }, person(userId), orgId, id, patch);
  return {
    ...{ db, orgId, projectId, ana, bia: bia.id, eva: eva.id, roleId, gh, deps, who, remote },
    ...{ choose, connect, pass, tasks, named, column, make, edit, person },
  };
}

async function delegatedBoard() {
  const b = await board();
  const { db, orgId, projectId, ana } = b;
  const agentId = f.agent.id;
  await grantScopes(db, orgId, agentId, [{ scope: "issues:write", connectionId: null }], ana);
  const switchAgent = async (enabled: boolean) =>
    setAgentTaskDelegation(db, ana, orgId, agentId, {
      revision: (await getAgentTaskDelegation(db, ana, orgId, agentId)).revision,
      enabled,
    });
  const allow = async (actions: readonly TaskAction[] = TASK_ACTIONS, repositoryIds = ["R-api"]) => {
    const found = (await listTeamBoardAgents(db, ana, orgId, projectId)).agents.find((a) => a.agentId === agentId);
    if (!found) throw new Error("missing agent");
    return setTeamBoardAgent(db, ana, orgId, projectId, {
      agentId,
      revision: found.revision,
      actions: [...actions],
      repositoryIds,
    });
  };
  const ask = async (userId: string, publicChannel = false) => {
    const channelId = publicChannel ? f.general.id : (await openPersonAgentDm(db, orgId, userId, agentId)).id;
    const msg = await postPersonMessage({ db, pubsub: f.pubsub }, userId, orgId, channelId, {
      body: "Track the release in Product",
    });
    const [run] = await db
      .insert(schema.agentRuns)
      .values({
        orgId,
        agentId,
        channelId,
        trigger: "mention",
        triggerMessageId: msg.id,
        threadRootId: msg.id,
        hop: 1,
        status: "running",
      })
      .onConflictDoUpdate({
        target: [schema.agentRuns.triggerMessageId, schema.agentRuns.agentId],
        set: { status: "running" },
      })
      .returning();
    if (!run) throw new Error("missing run");
    return { type: "agent" as const, agentId, channelId, runId: run.id, triggerMessageId: msg.id };
  };
  const stateOf = async (id: string) => (await githubSyncByTask(db, orgId, [id])).get(id)?.state;
  const audit = () =>
    db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "github.team_board_delegated"));
  const invoke = async (actor: Awaited<ReturnType<typeof ask>>, name: string, input: Record<string, unknown>) => {
    const ctx = { ...actor, db, orgId, threadRootId: actor.triggerMessageId };
    const tool = (await createIssueToolSource(f.artifactDeps).tools(ctx)).find((t) => t.name === name);
    if (!tool) throw Error("missing tool");
    return tool.execute(input, ctx);
  };
  return { ...b, agentId, allow, switchAgent, ask, stateOf, audit, invoke };
}

describe("delegated tasks", () => {
  test("finishing background work cannot close a task on a shared project", async () => {
    const b = await delegatedBoard();
    const remote = b.gh.add({ title: "Open review", fields: { "F-status": "s-In Progress" } });
    await b.pass();
    const task = await b.named("Open review");
    const [work] = await b.db
      .insert(schema.agentWorks)
      .values({
        orgId: b.orgId,
        agentId: b.agentId,
        channelId: f.general.id,
        anchorMessageId: crypto.randomUUID(),
        ownThread: false,
        title: "Review",
        status: "done",
        how: "agent",
        lastUpdateAt: new Date(),
        issueId: task.id,
      })
      .returning();
    if (!work) throw Error();
    await setWorkIssueState(b.deps, work, { ended: "done" });
    expect((await b.named("Open review")).status).toBe("in_progress");
    await b.pass();
    expect(remote.state).toBe("OPEN");
    expect(b.gh.calls.filter((v) => v.startsWith("PATCH "))).toEqual([]);
  });
  test("one agent, two requesters: only a project member can create, assign and sync a private issue once", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.bia),
      outsider = await b.ask(b.eva);
    const make = (a: typeof actor) =>
      createIssue(b.deps, a, b.orgId, {
        title: "Release",
        projectId: b.projectId,
        assignees: [{ type: "person", id: b.ana }],
      });
    await expect(make(actor)).rejects.toMatchObject({ code: "issue.board_people_only" });
    await b.switchAgent(true);
    await expect(make(actor)).rejects.toThrow();
    await b.allow(["create"]);
    await expect(make(actor)).rejects.toThrow();
    await b.allow();
    await expect(make(outsider)).rejects.toThrow();
    await expect(make({ ...actor, runId: outsider.runId })).rejects.toThrow();
    await expect(make(await b.ask(b.ana, true))).rejects.toThrow();
    const task = await make(actor);
    await expect(make(actor)).rejects.toThrow();
    expect(await b.tasks(b.eva)).toEqual([]);
    expect(await b.stateOf(task.id)).toBe("pending");
    expect(await b.audit()).toMatchObject([
      { actorId: b.agentId, onBehalfOfUserId: b.bia, runId: actor.runId, targetId: task.id },
    ]);
    await b.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, actor.runId));
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ repo: "acme/api", title: "Release", assignees: ["ana-dev"] }]);
    expect(await b.stateOf(task.id)).toBe("active");
    await b.pass();
    expect(b.gh.issues).toHaveLength(1);
    expect((await b.named("Release")).sprint).toBeFalsy();
  });

  test("the tools keep one destination and distinguish pending, failed and synced without copying the request", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.bia);
    await b.switchAgent(true);
    await b.allow(["create", "edit"], ["R-web"]);
    const create = (over: Record<string, unknown>) =>
      b.invoke(actor, "create_issue", { title: "Web report", project: "Product", ...over });
    for (const invalid of [
      {},
      { github_repository: "acme/api" },
      { github_repository: "acme/open" },
      { github_repository: "acme/other" },
      { github_repository: "acme/web", visible_to: "everyone" },
      { github_repository: "acme/web", private_github_project: "Product" },
      { github_repository: "acme/web", github_url: "https://github.com/acme/web/issues/2" },
    ]) {
      expect((await create(invalid)).isError).toBe(true);
    }
    expect(await b.tasks()).toEqual([]);
    const created = await create({ github_repository: "Acme/Web" });
    expect(created.content).toContain("GitHub sync pending");
    const task = await b.named("Web report");
    expect((await create({ github_repository: "acme/web", duplicate: true })).isError).toBe(true);
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ title: "Web report", repo: "acme/web" }]);
    const update = await b.invoke(actor, "update_issue", { issue: task.id, title: "New web report" });
    expect(update.content).toContain("GitHub sync pending");
    b.gh.state.publicRepository = true;
    await b.pass();
    expect(b.gh.issues[0]?.title).toBe("Web report");
    const read = () => b.invoke(actor, "list_issues", { issue: task.id });
    expect((await read()).content).toContain("GitHub sync: error");
    b.gh.state.publicRepository = false;
    await b.pass();
    expect((await read()).content).toContain("GitHub: synced");
    expect(b.gh.issues).toMatchObject([{ title: "New web report", repo: "acme/web" }]);
  });

  test("edit, checklist, assignment, status, sprint and close are independently enforced on an existing issue", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.bia);
    const remote = b.gh.add({
      title: "Test",
      body: issueBody("Before", JSON.stringify([["Ready", false]])),
      fields: { "F-status": "s-Todo", "F-sprint": "now" },
    });
    await b.pass();
    const task = await b.named("Test");
    const change = (input: Parameters<typeof updateIssue>[4]) => updateIssue(b.deps, actor, b.orgId, task.id, input);
    const assignees = [{ type: "person" as const, id: b.ana }];
    const [project] = await listIssueSprints(b.db, b.ana, b.orgId);
    const sprintId = project?.sprints.find((s) => s.name === "Sprint 4")?.id;
    expect(sprintId).toBeString();
    await b.switchAgent(true);
    await b.allow(["status"]);
    const check = () => setCriterion(b.deps, actor, b.orgId, task.id, task.criteria[0]?.id ?? "", true);
    await expect(check()).rejects.toMatchObject({ code: "issue.board_people_only" });
    for (const patch of [
      { title: "No" },
      { status: "done" as const },
      { status: "canceled" as const },
      { columnId: await b.column(null, "done") },
      { sprintId },
      { assignees },
      { projectId: null },
      { githubUrl: null },
      { parentIssueId: null },
      { addPullRequest: { url: "https://github.com/acme/api/pull/3", number: 3 } },
    ])
      await expect(change(patch)).rejects.toThrow();
    await change({ status: "in_progress" });
    await b.pass();
    expect(b.gh.cardOf(remote)?.fields["F-status"]).toBe("s-In Progress");
    await b.allow(["edit", "assign", "sprint", "close"]);
    await change({ title: "Ready", sprintId, assignees });
    await check();
    await change({ status: "done" });
    expect(await b.stateOf(task.id)).toBe("pending");
    await b.pass();
    expect(remote).toMatchObject({ title: "Ready", assignees: ["ana-dev"], state: "CLOSED" });
    expect(remote.body).toContain("- [x] Ready");
    expect(b.gh.cardOf(remote)?.fields).toMatchObject({ "F-status": "s-Done", "F-sprint": "soon" });
    expect(await b.stateOf(task.id)).toBe("active");
    expect(await b.audit()).toHaveLength(4);
  });

  test("a role, tool or policy withdrawn before publication stops the write, even after the agent is re-enabled", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.bia);
    await b.switchAgent(true);
    await b.allow();
    const make = (title: string) => createIssue(b.deps, actor, b.orgId, { title, projectId: b.projectId });
    const pending = await make("Private");
    await b.switchAgent(false);
    await b.switchAgent(true);
    await b.allow();
    await b.pass();
    expect(await b.stateOf(pending.id)).toBe("error");
    const other = await make("Other");
    const roles = schema.organizationMemberRoles;
    b.gh.state.onTarget = async () => {
      await b.db
        .delete(roles)
        .where(and(eq(roles.orgId, b.orgId), eq(roles.userId, b.bia), eq(roles.roleId, b.roleId)));
    };
    await b.pass();
    expect(await b.stateOf(other.id)).toBe("error");
    await expect(make("Too late")).rejects.toThrow();
    await b.db.insert(roles).values({ orgId: b.orgId, userId: b.bia, roleId: b.roleId });
    await grantScopes(b.db, b.orgId, b.agentId, [{ connectionId: null, scope: toolDenyScope("create_issue") }]);
    await expect(make("Not allowed")).rejects.toThrow();
    expect(b.gh.issues).toHaveLength(0);
    expect(b.gh.calls.some((v) => v.startsWith("POST "))).toBe(false);
  });

  test("revocation immediately hides the project, its task and hints while the stored audience is still stale", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.bia);
    b.gh.add({ title: "Private milestone" });
    await b.pass();
    const task = await b.named("Private milestone");
    expect((await b.invoke(actor, "list_issues", { project: "Product" })).content).toContain("Private milestone");
    const roles = schema.organizationMemberRoles;
    await b.db.delete(roles).where(and(eq(roles.orgId, b.orgId), eq(roles.userId, b.bia), eq(roles.roleId, b.roleId)));
    expect(await b.tasks(b.bia)).toEqual([]);
    expect((await listIssueProjects(b.db, b.bia, b.orgId)).projects.some((p) => p.id === b.projectId)).toBe(false);
    for (const who of [actor, b.person(b.bia)])
      await expect(getIssue(b.db, who, b.orgId, { id: task.id })).rejects.toThrow();
    expect((await b.invoke(actor, "list_issues", {})).content).not.toContain("Private milestone");
    expect((await b.invoke(actor, "list_issues", { project: "Typo" })).content).not.toContain("Product");
    expect(
      (await b.invoke(actor, "create_issue", { project: "Product", title: "Private milestone" })).content,
    ).not.toContain("Private milestone");
    expect(await b.tasks(b.ana)).toHaveLength(1);
  });

  test("neither a later edit of another field nor a restored role revives a refused request", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.bia);
    await b.switchAgent(true);
    await b.allow();
    const remote = b.gh.add({ title: "Original" });
    await b.pass();
    const task = await b.named("Original");
    await updateIssue(b.deps, actor, b.orgId, task.id, { title: "Unsent" });
    const roles = schema.organizationMemberRoles;
    await b.db.delete(roles).where(and(eq(roles.orgId, b.orgId), eq(roles.userId, b.bia), eq(roles.roleId, b.roleId)));
    await b.edit(task.id, { title: "Unsent", description: "Author edit" });
    await b.pass();
    expect(await b.stateOf(task.id)).toBe("error");
    await b.db.insert(roles).values({ orgId: b.orgId, userId: b.bia, roleId: b.roleId });
    await b.pass();
    expect(remote.title).toBe("Original");
    expect(await b.stateOf(task.id)).toBe("error");
    await b.edit(task.id, { title: "Reviewed" });
    await b.pass();
    expect(remote).toMatchObject({ title: "Reviewed", body: "Author edit" });
    expect(await b.stateOf(task.id)).toBe("active");
  });

  test("a changed GitHub login cannot redirect a delegated assignment to the login's new owner", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.ana);
    await b.switchAgent(true);
    await b.allow();
    const task = await createIssue(b.deps, actor, b.orgId, {
      projectId: b.projectId,
      title: "Check assignee",
      assignees: [{ type: "person", id: b.bia }],
    });
    b.gh.state.renamedAccount = "U-bia";
    await b.pass();
    expect(b.gh.issues).toHaveLength(0);
    expect(await b.stateOf(task.id)).toBe("error");
    b.gh.state.renamedAccount = "";
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ assignees: ["bia-dev"] }]);
    expect(await b.stateOf(task.id)).toBe("active");
  });

  test("revocation after attachment stops the remaining writes, including later reconciliation of the same card", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.ana);
    await b.switchAgent(true);
    await b.allow();
    const task = await createIssue(b.deps, actor, b.orgId, { projectId: b.projectId, title: "Partial" });
    await updateIssue(b.deps, actor, b.orgId, task.id, { status: "done" });
    b.gh.state.onAttach = async () => {
      b.gh.state.onAttach = undefined;
      await b.switchAgent(false);
    };
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ state: "OPEN", number: 1 }]);
    expect(b.gh.cards.size).toBe(1);
    expect(await b.stateOf(task.id)).toBe("error");
    await b.switchAgent(true);
    await b.allow();
    await b.pass();
    await b.pass();
    expect(await b.stateOf(task.id)).toBe("error");
    expect(b.gh.issues).toMatchObject([{ state: "OPEN", number: 1 }]);
    expect(b.gh.calls.filter((c) => /^PATCH|TeamField/.test(c))).toEqual([]);
    expect(b.gh.calls.filter((c) => c.startsWith("POST "))).toHaveLength(1);
  });

  test("a silently refused assignment stays unsynced and retries only under the original access", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.ana);
    await b.switchAgent(true);
    await b.allow();
    const task = await createIssue(b.deps, actor, b.orgId, {
      projectId: b.projectId,
      title: "Assigned",
      assignees: [{ type: "person", id: b.bia }],
    });
    b.gh.state.unassignable = ["bia-dev"];
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ assignees: [] }]);
    expect(await b.stateOf(task.id)).toBe("error");
    b.gh.state.unassignable = [];
    await setAgentRepositories(b.db, b.ana, b.orgId, b.agentId, ["acme/web"]);
    await expect(createIssue(b.deps, actor, b.orgId, { projectId: b.projectId, title: "Forbidden" })).rejects.toThrow();
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ assignees: [] }]);
    expect(await b.stateOf(task.id)).toBe("error");
    expect(b.gh.calls.filter((v) => v.startsWith("POST "))).toHaveLength(1);
  });

  test("concurrent requests for the same task commit one reservation and one issue, closed before publishing", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.ana);
    await b.switchAgent(true);
    await b.allow();
    const make = (title: string) => createIssue(b.deps, actor, b.orgId, { projectId: b.projectId, title });
    const requests = await Promise.allSettled([make("New case"), make("new   CASE")]);
    expect(requests.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const tasks = await b.tasks();
    expect(tasks).toHaveLength(1);
    const task = tasks[0];
    if (!task) throw Error();
    await updateIssue(b.deps, actor, b.orgId, task.id, { status: "done" });
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ state: "CLOSED" }]);
    expect(await b.stateOf(task.id)).toBe("active");
    expect(b.gh.calls.filter((v) => v.startsWith("POST "))).toHaveLength(1);
  });

  test("a missing acknowledgement is recovered by the original private issue, never a second create", async () => {
    const b = await delegatedBoard();
    const actor = await b.ask(b.ana);
    await b.switchAgent(true);
    await b.allow();
    const task = await createIssue(b.deps, actor, b.orgId, { projectId: b.projectId, title: "Keep one" });
    b.gh.state.dropCreate = true;
    await b.pass();
    expect(b.gh.issues).toHaveLength(1);
    const issue = b.gh.issues[0];
    if (!issue) throw Error();
    issue.title = "Remote change";
    await b.pass();
    expect(await b.stateOf(task.id)).toBe("error");
    expect(b.gh.issues).toHaveLength(1);
    issue.title = "Keep one";
    await b.pass();
    expect((await b.named("Keep one")).githubUrl).toBe("https://github.com/acme/api/issues/1");
    expect(await b.stateOf(task.id)).toBe("active");
    expect(b.gh.calls.filter((v) => v.startsWith("POST "))).toHaveLength(1);
  });
});

describe("connecting", () => {
  test("the plan proposes everything, connecting makes the missing columns once", async () => {
    const b = await board({ connect: false });
    const plan = await planTeamBoard(b.deps, b.who, b.remote);
    expect(plan.statuses.filter((s) => !s.columnId).map((s) => s.name)).toEqual(["Backlog", "Blocked"]);
    expect(plan.accounts.map((a) => a.userId)).toEqual([b.ana, null]);
    expect(await b.connect()).toMatchObject({ state: "active", number: 7, tasks: 0 });
    expect(await b.column("Backlog", "todo")).toBeString();
    await manageTeamBoard(b.deps, b.who, "disconnect");
    await b.connect();
    const made = await b.db.select().from(schema.issueColumns).where(eq(schema.issueColumns.name, "Backlog"));
    expect(made).toHaveLength(1);
  });

  test("only an administrator, only what they read on GitHub, never over open tasks nor a taken board", async () => {
    const b = await board({ connect: false });
    await expect(planTeamBoard(b.deps, { ...b.who, actorId: b.bia }, b.remote)).rejects.toThrow();
    b.gh.state.unreadable = ["R-web"];
    expect((await planTeamBoard(b.deps, b.who, b.remote)).repositories.map((r) => r.id)).toEqual(["R-api", "R-open"]);
    await expect(b.connect({ repositories: ["R-api", "R-web"] })).rejects.toThrow("project.denied");
    b.gh.state.unreadable = [];
    await expect(b.connect({ defaultRepository: "R-open" })).rejects.toMatchObject({ code: "project.default_public" });
    await expect(b.connect({ people: { [b.eva]: "U-bia" } })).rejects.toMatchObject({ code: "project.person" });
    await expect(b.connect({ audience: { roleIds: [], userIds: [] } })).rejects.toMatchObject({
      code: "issue.audience_empty",
    });
    const open = await b.make("For everyone");
    await expect(b.connect()).rejects.toMatchObject({ code: "project.has_tasks" });
    await b.edit(open.id, { projectId: null });
    await b.connect();
    const second = crypto.randomUUID();
    await b.db.insert(schema.issueProjects).values({ orgId: b.orgId, id: second, name: "Second" });
    await expect(connectTeamBoard(b.deps, { ...b.who, projectId: second }, b.remote, await b.choose())).rejects.toThrow(
      "project.connected_elsewhere",
    );
  });
});

describe("from GitHub", () => {
  test("open issues become tasks of the people it is shared with, once, with their fields", async () => {
    const b = await board();
    b.gh.add({
      title: "Login fails",
      body: "On Safari\r\n",
      labels: ["Bug"],
      assignees: ["bia-dev"],
      fields: { "F-status": "s-Backlog", "F-priority": "p-Maximum" },
    });
    b.gh.add({ title: "No fields yet", repo: "acme/open" });
    b.gh.add({ title: "Old", state: "CLOSED" });
    expect(await b.pass()).toEqual({ completed: 1, failed: 0 });
    await b.pass();
    expect((await b.tasks()).map((t) => t.title).sort()).toEqual(["Login fails", "No fields yet"]);
    const task = await b.named("Login fails");
    expect(task).toMatchObject({
      description: "On Safari",
      status: "todo",
      columnId: await b.column("Backlog"),
      priority: "high",
      labels: ["bug"],
      assignees: [{ type: "person", id: b.bia }],
      githubUrl: "https://github.com/acme/api/issues/1",
      githubSync: { state: "active" },
    });
    expect((await b.tasks(b.bia)).length).toBe(2);
    expect(await b.tasks(b.eva)).toEqual([]);
    // Reading alone wrote nothing on GitHub.
    expect(b.gh.calls.filter((c) => /^(POST|PATCH)|TeamField|TeamAttach/.test(c))).toEqual([]);
  });

  test("later changes follow, closing and reopening too", async () => {
    const b = await board();
    const issue = b.gh.add({ title: "Login fails", fields: { "F-status": "s-Todo" } });
    await b.pass();
    const { id } = await b.named("Login fails");
    const now = () => getIssue(b.db, b.person(b.ana), b.orgId, { id });
    Object.assign(issue, { title: "Login fails on Safari", labels: ["bug"], assignees: ["ana-dev"] });
    b.gh.cards.get("C1")!.fields = { "F-status": "s-In Progress", "F-priority": "p-Low" };
    await b.pass();
    expect(await now()).toMatchObject({
      title: "Login fails on Safari",
      status: "in_progress",
      priority: "low",
      labels: ["bug"],
      assignees: [{ type: "person", id: b.ana }],
    });
    Object.assign(issue, { state: "CLOSED", stateReason: "COMPLETED", assignees: [] });
    b.gh.cards.get("C1")!.fields["F-status"] = "s-Done";
    await b.pass();
    expect(await now()).toMatchObject({ status: "done", assignees: [] });
    Object.assign(issue, { state: "CLOSED", stateReason: "NOT_PLANNED" });
    await b.pass();
    expect((await now()).status).toBe("canceled");
    Object.assign(issue, { state: "OPEN", stateReason: "REOPENED" });
    b.gh.cards.get("C1")!.fields["F-status"] = "s-Todo";
    await b.pass();
    expect((await now()).status).toBe("todo");
  });

  test("a task deleted here leaves its issue alone and does not come back", async () => {
    const b = await board();
    const issue = b.gh.add({ title: "Noise" });
    await b.pass();
    await deleteIssue({ db: b.db, pubsub: f.pubsub } as never, b.ana, b.orgId, (await b.named("Noise")).id);
    await b.pass();
    expect(await b.tasks()).toEqual([]);
    expect(issue.state).toBe("OPEN");
  });
});

describe("to GitHub", () => {
  test("a new task makes its issue in the board's repository, in its column, priority and sprint", async () => {
    const b = await board();
    const task = await b.make("Ship it", {
      description: "Today",
      priority: "high",
      criteria: ["Has a test"],
      assignees: [{ type: "person", id: b.bia }],
    });
    expect(task.audience).toMatchObject({ mode: "people" });
    expect((await b.named("Ship it")).githubSync?.state).toBe("pending");
    await b.edit(task.id, { columnId: await b.column("Blocked") });
    await b.pass();
    await b.pass();
    const [issue, ...others] = b.gh.issues;
    expect(others).toEqual([]);
    expect(issue).toMatchObject({ repo: "acme/api", title: "Ship it", assignees: ["bia-dev"], state: "OPEN" });
    expect(issue?.body).toContain("Today");
    expect(issue?.body).toContain("- [ ] Has a test");
    expect(b.gh.cardOf(issue!)?.fields).toEqual({
      "F-status": "s-Blocked",
      "F-priority": "p-Hight",
      "F-sprint": "now",
    });
    const synced = await b.named("Ship it");
    expect(synced).toMatchObject({
      githubUrl: "https://github.com/acme/api/issues/1",
      githubSync: { state: "active" },
    });
    expect(synced.criteria).toHaveLength(1);
    expect(synced.description).toBe("Today");
  });

  test("work in the backlog has no sprint, and anyone the board is shared with makes issues", async () => {
    const b = await board();
    const task = await b.make("Someday", { githubRepository: { id: "R-web" } }, b.bia);
    await b.edit(task.id, { columnId: await b.column("Backlog") }, b.bia);
    await b.pass();
    expect(b.gh.issues[0]).toMatchObject({ repo: "acme/web", title: "Someday" });
    expect(b.gh.cardOf(b.gh.issues[0]!)?.fields).toEqual({ "F-status": "s-Backlog", "F-priority": "p-Medium" });
  });

  test("description review holds both texts, rechecks grants and invalidates a decision after an intervening edit", async () => {
    const b = await board();
    const issue = b.gh.add({ title: "Review", body: "Original", fields: { "F-status": "s-Todo" } });
    await b.pass();
    const { id } = await b.named("Review");
    await b.edit(id, { description: "Local", title: "New title" });
    issue.body = "Remote";
    await b.pass();
    const read = () => teamDescriptions(b.deps, b.who);
    expect(issue).toMatchObject({ title: "New title", body: "Remote" });
    expect(await b.named("New title")).toMatchObject({ description: "Local" });
    expect((await b.tasks())[0]?.githubSync?.state).toBe("conflict");
    await expect(teamDescriptions(b.deps, { ...b.who, actorId: b.bia })).rejects.toThrow();
    const [review] = await read();
    expect(review).toMatchObject({ taskId: id, local: "Local", remote: "Remote" });
    if (!review) throw Error("missing conflict");
    const choose = (revision: string, description: string) =>
      teamDescriptions(b.deps, b.who, { taskId: id, revision, description });
    await expect(choose("wrong", "Never")).rejects.toThrow("project.stale");
    await choose(review.revision, "First decision");
    expect(await read()).toHaveLength(0);
    issue.body = "Revised";
    await b.pass();
    expect(issue.body).toBe("Revised");
    expect(await b.named("New title")).toMatchObject({ description: "Local" });
    const [revised] = await read();
    expect(revised).toMatchObject({ remote: "Revised", local: "Local" });
    if (!revised) throw Error("missing new conflict");
    await expect(choose(review.revision, "Expired")).rejects.toThrow("project.stale");
    await choose(revised.revision, "Local and revised");
    await b.pass();
    expect(issue.body).toBe("Local and revised");
    expect(await b.named("New title")).toMatchObject({ description: "Local and revised" });
    expect((await b.tasks())[0]?.githubSync?.state).toBe("active");
    b.gh.calls.length = 0;
    await b.pass();
    expect(b.gh.calls.filter((x) => x.startsWith("PATCH"))).toHaveLength(0);
    expect(await read()).toEqual([]);
  });

  test("edits follow in one write, and what only GitHub has stays", async () => {
    const b = await board();
    const issue = b.gh.add({
      title: "Login fails",
      labels: ["Bug", "x".repeat(45)],
      assignees: ["ana-dev"],
      fields: { "F-status": "s-Todo", "F-priority": "p-Maximum" },
    });
    await b.pass();
    const task = await b.named("Login fails");
    await b.edit(task.id, { title: "Login fails on Safari", labels: ["bug", "web"] });
    await b.edit(task.id, { description: "Steps", assignees: [] }, b.bia);
    b.gh.calls.length = 0;
    await b.pass();
    expect(b.gh.calls.filter((c) => c.startsWith("PATCH"))).toHaveLength(1);
    expect(issue).toMatchObject({
      title: "Login fails on Safari",
      body: "Steps",
      labels: ["Bug", "x".repeat(45), "web"],
      assignees: [],
    });
    expect(b.gh.cardOf(issue)?.fields["F-priority"]).toBe("p-Maximum");
    b.gh.calls.length = 0;
    await b.pass();
    expect(b.gh.calls.filter((c) => /^PATCH|TeamField/.test(c))).toEqual([]);
  });

  test("done closes the issue, canceled closes it as not planned, going back opens it", async () => {
    const b = await board();
    const issue = b.gh.add({ title: "A", fields: { "F-status": "s-Todo" } });
    await b.pass();
    const { id } = await b.named("A");
    await b.edit(id, { status: "done" });
    await b.pass();
    expect(issue).toMatchObject({ state: "CLOSED", stateReason: "COMPLETED" });
    expect(b.gh.cardOf(issue)?.fields["F-status"]).toBe("s-Done");
    await b.edit(id, { status: "canceled" });
    await b.pass();
    expect(issue).toMatchObject({ state: "CLOSED", stateReason: "NOT_PLANNED" });
    await b.pass();
    expect((await b.named("A")).status).toBe("canceled");
    await b.edit(id, { status: "in_progress" });
    await b.pass();
    expect(issue.state).toBe("OPEN");
    expect(b.gh.cardOf(issue)?.fields["F-status"]).toBe("s-In Progress");
  });

  test("an answer that never came never makes a second issue", async () => {
    const b = await board();
    await b.make("Once");
    b.gh.state.dropCreate = true;
    expect((await b.pass()).failed).toBe(1);
    expect((await b.pass()).completed).toBe(1);
    expect(b.gh.issues.map((i) => i.title)).toEqual(["Once"]);
    expect((await b.named("Once")).githubUrl).toEndWith("/issues/1");
  });

  test("one issue GitHub refuses is told on its task, and the others go on", async () => {
    const b = await board();
    b.gh.add({ title: "Bad", fields: { "F-status": "s-Todo" } });
    b.gh.add({ title: "Good" });
    await b.pass();
    await b.edit((await b.named("Bad")).id, { title: "Worse" });
    b.gh.state.refuse = 422;
    expect((await b.pass()).completed).toBe(1);
    expect((await b.named("Worse")).githubSync?.state).toBe("error");
    expect((await b.named("Good")).githubSync?.state).toBe("active");
    b.gh.state.refuse = null;
    await b.pass();
    expect(b.gh.issues[0]?.title).toBe("Worse");
    expect((await b.named("Worse")).githubSync?.state).toBe("active");
  });

  test("someone GitHub can't assign keeps the task here", async () => {
    const b = await board();
    b.gh.state.unassignable = ["bia-dev"];
    await b.make("Hers", { assignees: [{ type: "person", id: b.bia }] });
    await b.pass();
    await b.pass();
    expect(b.gh.issues[0]?.assignees).toEqual([]);
    expect((await b.named("Hers")).assignees).toEqual([{ type: "person", id: b.bia }]);
  });

  test("an edit while GitHub is being read is never lost", async () => {
    const b = await board();
    const issue = b.gh.add({ title: "A" });
    await b.pass();
    const { id } = await b.named("A");
    issue.title = "Theirs";
    b.gh.state.onOpen = async () => {
      b.gh.state.onOpen = undefined;
      await b.edit(id, { description: "typed meanwhile" });
    };
    await b.pass();
    await b.pass();
    expect(await b.named("Theirs")).toMatchObject({ description: "typed meanwhile" });
    expect(issue.body).toBe("typed meanwhile");
  });
});

describe("sprints", () => {
  const written = (b: Awaited<ReturnType<typeof board>>) => b.gh.calls.filter((c) => /TeamField|TeamClear/.test(c));
  const sprintOf = async (b: Awaited<ReturnType<typeof board>>, title: string) => (await b.named(title)).sprint?.name;
  const idOf = async (b: Awaited<ReturnType<typeof board>>, name: string) => {
    const [project] = await listIssueSprints(b.db, b.ana, b.orgId);
    return project?.sprints.find((s) => s.name === name)?.id as string;
  };

  test("the project's sprints are GitHub's, and follow a rename, a new one and one taken out", async () => {
    const b = await board();
    b.gh.add({ title: "Login", fields: { "F-status": "s-Todo", "F-sprint": "now" } });
    b.gh.add({ title: "Later", fields: { "F-status": "s-Todo", "F-sprint": "soon" } });
    await b.pass();
    const [project] = await listIssueSprints(b.db, b.bia, b.orgId);
    expect(project).toMatchObject({
      projectId: b.projectId,
      github: { url: "https://github.com/orgs/acme/projects/7/settings" },
      unplannedColumns: [await b.column("Backlog")],
    });
    expect(project?.sprints.map((s) => s.name)).toEqual(["Sprint 1", "Sprint 2", "Sprint 3", "Sprint 4"]);
    // Not even their names to who doesn't see the tasks, and nobody changes them here.
    expect(await listIssueSprints(b.db, b.eva, b.orgId)).toEqual([]);
    await expect(saveIssueSprints(b.deps, b.ana, b.orgId, b.projectId, [])).rejects.toMatchObject({
      code: "issue_sprint.github",
    });
    b.gh.sprints.active = [
      { id: "now", title: "Launch", startDate: b.gh.sprints.active[0]!.startDate, duration: 14 },
      { id: "new", title: "Sprint 5", startDate: "2090-01-01", duration: 7 },
    ];
    delete b.gh.cards.get("C2")!.fields["F-sprint"];
    await b.pass();
    expect((await b.named("Login")).sprint).toMatchObject({ name: "Launch", days: 14 });
    expect((await b.named("Later")).sprint).toBeNull();
    expect((await listIssueSprints(b.db, b.ana, b.orgId))[0]?.sprints.map((s) => s.name)).toEqual([
      "Sprint 1",
      "Sprint 2",
      "Launch",
      "Sprint 5",
    ]);
    await b.pass();
    expect(written(b)).toEqual([]);
  });

  test("a card's sprint and a task's follow each other, taking it out too", async () => {
    const b = await board();
    b.gh.add({ title: "Login", fields: { "F-status": "s-Todo", "F-sprint": "past" } });
    await b.pass();
    const { id } = await b.named("Login");
    const card = b.gh.cards.get("C1")!;
    expect(await sprintOf(b, "Login")).toBe("Sprint 2");
    card.fields["F-sprint"] = "now";
    await b.pass();
    expect(await sprintOf(b, "Login")).toBe("Sprint 3");
    expect(written(b)).toEqual([]);
    await b.edit(id, { sprintId: await idOf(b, "Sprint 4") });
    await b.pass();
    expect(card.fields["F-sprint"]).toBe("soon");
    await b.edit(id, { sprintId: null });
    await b.pass();
    expect(card.fields).not.toHaveProperty("F-sprint");
    card.fields["F-sprint"] = "soon";
    await b.pass();
    delete card.fields["F-sprint"];
    await b.pass();
    expect((await b.named("Login")).sprint).toBeNull();
    expect(written(b)).toHaveLength(2);
  });

  test("a board connected before sprints were followed takes GitHub's, and never empties them", async () => {
    const b = await board();
    b.gh.add({ title: "Login", fields: { "F-status": "s-Todo", "F-sprint": "now" } });
    b.gh.add({ title: "No sprint", fields: { "F-status": "s-Todo" } });
    await b.pass();
    await b.db.update(schema.issues).set({ sprintId: null });
    await b.db.delete(schema.issueSprints);
    await b.db.update(schema.taskExternalLinks).set({ base: sql`base - 'sprint'` });
    await b.pass();
    expect(await sprintOf(b, "Login")).toBe("Sprint 3");
    expect((await b.named("No sprint")).sprint).toBeNull();
    expect(written(b)).toEqual([]);
  });

  test("sprints GitHub stops answering, or a field that is gone, never empty a card", async () => {
    const b = await board();
    b.gh.add({ title: "Login", fields: { "F-status": "s-Todo", "F-sprint": "now" } });
    await b.pass();
    const { finished, active } = b.gh.sprints;
    Object.assign(b.gh.sprints, { finished: [], active: [] });
    await b.pass();
    await b.pass();
    Object.assign(b.gh.sprints, { finished, active });
    await b.pass();
    expect(await sprintOf(b, "Login")).toBe("Sprint 3");
    b.gh.board.fields.nodes = b.gh.board.fields.nodes.filter((x) => x.id !== "F-sprint");
    expect(await b.pass()).toEqual({ completed: 1, failed: 0 });
    expect(await sprintOf(b, "Login")).toBe("Sprint 3");
    expect(b.gh.cards.get("C1")?.fields["F-sprint"]).toBe("now");
    expect(written(b)).toEqual([]);
  });

  test("what the current sprint and the last one finished comes in too, dated when it was", async () => {
    const b = await board();
    const closed = { state: "CLOSED" as const, stateReason: "COMPLETED", closedAt: "2026-01-02T03:04:05.000Z" };
    b.gh.add({ title: "Shipped", ...closed, fields: { "F-status": "s-Done", "F-sprint": "past" } });
    b.gh.add({ title: "Long ago", ...closed, fields: { "F-status": "s-Done", "F-sprint": "old" } });
    b.gh.add({ title: "Closed in Todo", ...closed, fields: { "F-status": "s-Todo", "F-sprint": "now" } });
    await b.pass();
    await b.pass();
    expect((await b.tasks()).map((t) => t.title)).toEqual(["Shipped"]);
    const task = await b.named("Shipped");
    expect(task).toMatchObject({ status: "done", sprint: { name: "Sprint 2" }, updatedAt: closed.closedAt });
    await deleteIssue({ db: b.db, pubsub: f.pubsub } as never, b.ana, b.orgId, task.id);
    await b.pass();
    expect(await b.tasks()).toEqual([]);
  });

  test("a new task goes to the sprint chosen for it, or to none when that was the choice", async () => {
    const b = await board();
    await b.pass();
    await b.make("Next week", { sprintId: await idOf(b, "Sprint 4") });
    await b.make("Someday", { sprintId: null });
    await b.make("Unsaid");
    await b.pass();
    await b.pass();
    const at = (title: string) => b.gh.cardOf(b.gh.issues.find((i) => i.title === title)!)?.fields["F-sprint"];
    expect([at("Next week"), at("Someday"), at("Unsaid")]).toEqual(["soon", undefined, "now"]);
    expect(await sprintOf(b, "Unsaid")).toBe("Sprint 3");
    expect(await sprintOf(b, "Someday")).toBeUndefined();
  });
});

describe("the project's own fields", () => {
  const written = (b: Awaited<ReturnType<typeof board>>) =>
    b.gh.calls.filter((c) => /TeamField|TeamClear|Sub$|^PATCH/.test(c));
  const own = async (b: Awaited<ReturnType<typeof board>>) => {
    const [project] = await listIssueSprints(b.db, b.ana, b.orgId);
    const field = (name: string) => {
      const found = project?.fields.find((f) => f.name === name);
      if (!found) throw Error(name);
      return { id: found.id, option: (o: string) => found.options.find((x) => x.name === o)?.id as string };
    };
    return { fields: project?.fields ?? [], field };
  };
  const has = (task: Awaited<ReturnType<typeof getIssue>>) =>
    Object.fromEntries(task.fields.map((f) => [f.name, f.value.name]));

  test("GitHub's priorities, areas, labels and dates come as they are, and reading them writes nothing", async () => {
    const b = await board();
    b.gh.add({ title: "A", fields: { "F-priority": "p-Maximum", "F-area": "a-App", "F-deadline": "2026-12-24" } });
    b.gh.add({ title: "B", fields: { "F-priority": "p-Hight" } });
    b.gh.add({ title: "C" });
    await b.pass();
    await b.pass();
    const { fields } = await own(b);
    expect(fields.map((f) => [f.kind, f.name, f.options.map((o) => o.name)])).toEqual([
      ["priority", "Priority", ["Low", "Medium", "Hight", "Maximum"]],
      ["select", "Area", ["App", "Web"]],
      ["labels", "Labels", ["Bug"]],
    ]);
    const a = await b.named("A");
    expect([has(a), a.priority, a.dueDate]).toEqual([{ Priority: "Maximum", Area: "App" }, "high", "2026-12-24"]);
    const second = await b.named("B");
    expect([has(second), second.priority]).toEqual([{ Priority: "Hight" }, "high"]);
    expect(has(await b.named("C"))).toEqual({});
    expect(written(b)).toEqual([]);
  });

  test("each board column has its status's color there, and the status is no field of a task", async () => {
    const b = await board();
    b.gh.add({ title: "A", fields: { "F-status": "s-Blocked" } });
    await b.pass();
    const [project] = await listIssueSprints(b.db, b.ana, b.orgId);
    const a = await b.named("A");
    expect(project?.columnColors.find((c) => c.columnId === a.columnId)?.color).toBe("#d1242f");
    expect(project?.columnColors.map((c) => c.color).sort()).toEqual(["#d1242f", "amber", "graphite", "sky", "violet"]);
    expect(project?.fields.map((f) => f.name)).toEqual(["Priority", "Area", "Labels"]);
    expect(has(a)).toEqual({});
  });

  test("a board connected before they were followed takes GitHub's, keeps a date only it had, and empties nothing", async () => {
    const b = await board();
    const fields = { "F-priority": "p-Maximum", "F-area": "a-Web", "F-deadline": "2026-12-24" };
    b.gh.add({ title: "A", fields: { ...fields } });
    b.gh.add({ title: "Dated here" });
    await b.pass();
    await b.db.update(schema.issues).set({ fieldValues: {}, dueDate: null });
    await b.db.delete(schema.issueFields);
    await b.db.update(schema.taskExternalLinks).set({ base: sql`(base - 'fields') || '{"priority":"high"}'` });
    const here = await b.named("Dated here");
    await b.db.update(schema.issues).set({ dueDate: "2027-01-01" }).where(eq(schema.issues.id, here.id));
    await b.pass();
    const a = await b.named("A");
    expect([has(a), a.dueDate]).toEqual([{ Priority: "Maximum", Area: "Web" }, "2026-12-24"]);
    expect(b.gh.cards.get("C1")?.fields).toMatchObject(fields);
    expect(b.gh.cards.get("C2")?.fields).toEqual({ "F-deadline": "2027-01-01" });
    expect(written(b)).toHaveLength(1);
  });

  test("each goes to GitHub when it changes here, cleared too, and one of the three is the first that reads as it", async () => {
    const b = await board();
    b.gh.add({ title: "A", fields: { "F-priority": "p-Maximum" } });
    await b.pass();
    const { id } = await b.named("A");
    const { field } = await own(b);
    const [priority, area] = [field("Priority"), field("Area")];
    const card = () => b.gh.cards.get("C1")?.fields;
    await b.edit(id, {
      fields: { [priority.id]: priority.option("Hight"), [area.id]: area.option("Web") },
      dueDate: "2026-12-31",
      labels: ["bug", "new one"],
    });
    await b.pass();
    expect(card()).toMatchObject({ "F-priority": "p-Hight", "F-area": "a-Web", "F-deadline": "2026-12-31" });
    expect(b.gh.issues[0]?.labels).toEqual(["bug", "new one"]);
    // Already one that reads as high: an older app that says "high" changes nothing.
    await b.edit(id, { priority: "high" });
    expect(has(await b.named("A")).Priority).toBe("Hight");
    await b.edit(id, { priority: "low", fields: { [area.id]: null }, dueDate: null });
    await b.pass();
    expect(card()).toEqual({ "F-priority": "p-Low" });
    await expect(b.edit(id, { fields: { [area.id]: "a-Gone" } })).rejects.toMatchObject({
      code: "issue_field.not_found",
    });
    // Out of the project its fields stay behind.
    expect((await b.edit(id, { projectId: null })).fields).toEqual([]);
  });

  test("a field gone from GitHub, and back, never empties a card", async () => {
    const b = await board();
    b.gh.add({ title: "A", fields: { "F-area": "a-App" } });
    await b.pass();
    const all = b.gh.board.fields.nodes;
    b.gh.board.fields.nodes = all.filter((f) => f.id !== "F-area");
    await b.pass();
    expect(has(await b.named("A"))).toEqual({});
    b.gh.board.fields.nodes = all;
    await b.pass();
    expect(has(await b.named("A"))).toEqual({ Area: "App" });
    expect(written(b)).toEqual([]);
  });

  test("a sub-issue is a sub-task, both ways, whatever order they come in", async () => {
    const b = await board();
    b.gh.add({ title: "Child", parent: "I2" });
    b.gh.add({ title: "Parent" });
    await b.pass();
    await b.pass();
    const [child, parent] = [await b.named("Child"), await b.named("Parent")];
    expect(child.parentIssueId).toBe(parent.id);
    expect(written(b)).toEqual([]);
    await b.edit(child.id, { parentIssueId: null });
    await b.pass();
    expect(b.gh.issues[0]?.parent).toBeUndefined();
    await b.edit(parent.id, { parentIssueId: child.id });
    await b.pass();
    expect(b.gh.issues[1]?.parent).toBe("I1");
    await expect(b.edit(child.id, { parentIssueId: parent.id })).rejects.toMatchObject({ code: "issue.parent_loop" });
    // One made here under a task is made under its issue.
    await b.make("Step", { parentIssueId: child.id });
    await b.pass();
    expect(b.gh.issues.find((i) => i.title === "Step")?.parent).toBe("I1");
  });

  test("a sub-issue GitHub refuses is told on its task, and the rest goes on", async () => {
    const b = await board();
    b.gh.add({ title: "A" });
    b.gh.add({ title: "B" });
    await b.pass();
    b.gh.state.flat = true;
    await b.edit((await b.named("A")).id, { parentIssueId: (await b.named("B")).id });
    await b.edit((await b.named("B")).id, { title: "B2" });
    expect(await b.pass()).toEqual({ completed: 1, failed: 0 });
    expect((await b.named("A")).githubSync?.state).toBe("error");
    expect(b.gh.issues[1]?.title).toBe("B2");
    b.gh.state.flat = false;
    await b.pass();
    expect((await b.named("A")).githubSync?.state).toBe("active");
  });
});

describe("who", () => {
  test("a public repository needs a yes, and one off the board is refused", async () => {
    const b = await board();
    await expect(b.make("Leak", { githubRepository: { id: "R-open" } })).rejects.toMatchObject({
      code: "issue.board_public",
    });
    await expect(b.make("Else", { githubRepository: { id: "R-x" } })).rejects.toMatchObject({
      code: "issue.board_repository",
    });
    await b.make("Said", { githubRepository: { id: "R-open", confirmPublic: true } });
    await b.pass();
    expect(b.gh.issues.map((i) => i.repo)).toEqual(["acme/open"]);
  });

  test("outsiders and agents can't write on it, and nobody shares a task wider", async () => {
    const b = await board();
    await expect(b.make("Mine", {}, b.eva)).rejects.toMatchObject({ code: "issue.board_forbidden" });
    await expect(teamBoardStatus(b.deps, { ...b.who, actorId: b.eva })).rejects.toThrow();
    const task = await b.make("Ours", { audience: { mode: "everyone" } });
    expect(await b.tasks(b.eva)).toEqual([]);
    await expect(
      setIssueAudience({ db: b.db }, b.person(b.ana), b.orgId, task.id, { mode: "everyone" }),
    ).rejects.toMatchObject({ code: "issue.audience_board" });
    await expect(b.edit(task.id, { assignees: [{ type: "person", id: b.eva }] })).rejects.toMatchObject({
      code: "issue.assignee_outside",
    });
  });

  test("listing projects checks named and role-based access for each reader, including a former member", async () => {
    const b = await board();
    const departed = "former-member";
    const boards = [
      { projectId: "both", settings: { audience: { userIds: [b.eva, departed], roleIds: [b.roleId] } } },
      { projectId: "role", settings: { audience: { userIds: [], roleIds: [b.roleId] } } },
      { projectId: "named", settings: { audience: { userIds: [b.bia], roleIds: [] } } },
    ];
    const missing = (...ids: string[]) => boardsMissingReaders(b.db, b.orgId, boards, ids);
    expect(await missing(b.bia)).toEqual(new Set());
    expect(await missing(b.bia, b.eva)).toEqual(new Set(["role", "named"]));
    expect(await missing(departed)).toEqual(new Set(["role", "named", "both"]));
  });

  test("joining the role shows every task, leaving it hides them", async () => {
    const b = await board();
    b.gh.add({ title: "A" });
    await b.pass();
    const roles = schema.organizationMemberRoles;
    const task = await b.named("A");
    expect((await idRef(b.db, b.bia, b.orgId, task.id)).kind).toBe("task");
    await b.db.insert(roles).values({ orgId: b.orgId, userId: b.eva, roleId: b.roleId });
    await b.db.delete(roles).where(and(eq(roles.userId, b.bia), eq(roles.roleId, b.roleId)));
    // The next pass hasn't refreshed the stored audience yet.
    await expect(idRef(b.db, b.bia, b.orgId, task.id)).rejects.toThrow("Nothing here has this id");
    await expect(b.make("Step", { projectId: null, parentIssueId: task.id }, b.bia)).rejects.toThrow("parent issue");
    await b.pass();
    expect((await b.tasks(b.eva)).map((t) => t.title)).toEqual(["A"]);
    expect(await b.tasks(b.bia)).toEqual([]);
  });

  test("a task that joins the project becomes the board's and gets its issue; one that leaves stops following", async () => {
    const b = await board();
    const loose = await b.make("Loose", { projectId: null });
    await b.edit(loose.id, { projectId: b.projectId });
    expect(await b.db.select().from(schema.issues).where(eq(schema.issues.id, loose.id))).toMatchObject([
      { restricted: true },
    ]);
    await b.pass();
    expect(b.gh.issues[0]?.title).toBe("Loose");
    await b.edit(loose.id, { projectId: null });
    await b.edit(loose.id, { title: "Elsewhere" });
    await b.pass();
    expect(b.gh.issues[0]?.title).toBe("Loose");
    expect(await b.tasks()).toEqual([]);
  });
});

describe("the connection", () => {
  test("someone matched with their GitHub account later gets their issues, and theirs reach GitHub", async () => {
    const b = await board({ connect: false });
    await b.connect({ people: { [b.ana]: "U-ana" } });
    b.gh.add({ title: "Bia's", assignees: ["bia-dev"] });
    await b.pass();
    expect((await b.named("Bia's")).assignees).toEqual([]);
    expect((await matchTeamBoard(b.deps, b.who)).map((a) => a.userId)).toEqual([b.ana, null]);

    const both = { [b.ana]: "U-ana", [b.bia]: "U-bia" };
    expect((await matchTeamBoard(b.deps, b.who, both)).map((a) => a.userId)).toEqual([b.ana, b.bia]);
    const [row] = await b.db.select().from(schema.projectIntegrations);
    expect(row?.nextSync && row.nextSync <= new Date()).toBe(true);
    await b.pass();
    expect((await b.named("Bia's")).assignees).toMatchObject([{ type: "person", id: b.bia }]);
    await b.make("New one", { assignees: [{ type: "person", id: b.bia }] });
    await b.pass();
    expect(b.gh.issues.find((i) => i.title === "New one")?.assignees).toEqual(["bia-dev"]);

    // Taken back, nothing assigned changes on either side.
    await matchTeamBoard(b.deps, b.who, { [b.ana]: "U-ana" });
    await b.pass();
    expect((await b.named("Bia's")).assignees).toMatchObject([{ type: "person", id: b.bia }]);
    expect(b.gh.issues.find((i) => i.title === "Bia's")?.assignees).toEqual(["bia-dev"]);
  });

  test("only administrators match people, each account once, with someone who sees the tasks", async () => {
    const b = await board();
    await expect(matchTeamBoard(b.deps, { ...b.who, actorId: b.bia })).rejects.toThrow();
    const refused = { code: "project.person" };
    await expect(matchTeamBoard(b.deps, b.who, { [b.eva]: "U-bia" })).rejects.toMatchObject(refused);
    await expect(matchTeamBoard(b.deps, b.who, { [b.bia]: "U-nobody" })).rejects.toMatchObject(refused);
    await expect(matchTeamBoard(b.deps, b.who, { [b.ana]: "U-bia", [b.bia]: "U-bia" })).rejects.toMatchObject(refused);
    expect((await matchTeamBoard(b.deps, b.who)).map((a) => a.userId)).toEqual([b.ana, b.bia]);
  });

  test("paused, nothing moves; GitHub down, it waits and says so; a webhook wakes it", async () => {
    const b = await board();
    b.gh.add({ title: "A" });
    await manageTeamBoard(b.deps, b.who, "pause");
    expect(await b.pass()).toEqual({ completed: 0, failed: 0 });
    await manageTeamBoard(b.deps, b.who, "resume");
    b.gh.state.down = true;
    expect(await b.pass()).toEqual({ completed: 0, failed: 1 });
    expect(await teamBoardStatus(b.deps, b.who)).toMatchObject({ failures: 1 });
    expect(await runTeamBoards({ ...b.deps, settleMs: 0 })).toEqual({ completed: 0, failed: 0 });
    b.gh.state.down = false;
    await b.pass();
    expect(await b.tasks()).toHaveLength(1);
    expect(await runTeamBoards({ ...b.deps, settleMs: 0 })).toEqual({ completed: 0, failed: 0 });
    await wakeProjectSync(b.db, { orgId: b.orgId, installation: "11" });
    expect(await runTeamBoards({ ...b.deps, settleMs: 0 })).toEqual({ completed: 1, failed: 0 });
  });

  test("a change that arrives during a pass runs another right after it", async () => {
    const b = await board();
    b.gh.state.onOpen = () => wakeProjectSync(b.db, { orgId: b.orgId, installation: "11" });
    await b.pass();
    b.gh.state.onOpen = undefined;
    expect(await runTeamBoards({ ...b.deps, settleMs: 0 })).toEqual({ completed: 1, failed: 0 });
  });

  test("whoever connected it loses the right to: it stops instead of going on in their name", async () => {
    const b = await board();
    b.gh.add({ title: "A" });
    await b.db.update(schema.projectIntegrations).set({
      settings: sql`jsonb_set(${schema.projectIntegrations.settings}, '{actorId}', to_jsonb(${b.bia}::text))`,
    });
    expect(await b.pass()).toEqual({ completed: 0, failed: 1 });
    expect(await b.tasks()).toEqual([]);
  });
});

describe("comments (ADR 0328)", () => {
  async function talk() {
    const b = await board();
    /** The conversation of a task as its people read it, oldest first. */
    const said = async (title: string) => {
      const task = await b.named(title);
      const rows = await b.db
        .select()
        .from(schema.messages)
        .where(and(eq(schema.messages.orgId, b.orgId), eq(schema.messages.threadId, task.conversation?.rootId ?? "")))
        .orderBy(schema.messages.createdAt, schema.messages.id);
      return rows.filter((m) => !m.deletedAt);
    };
    const write = async (title: string, body: string, github?: { confirmPublic?: boolean }, userId = b.ana) => {
      const at = await ensureTaskConversation(b.db, (await b.named(title)).id);
      const input = { body, threadId: at.rootId, ...(github ? { github } : {}) };
      return postPersonMessage({ db: b.db, pubsub: f.pubsub }, userId, b.orgId, at.channelId, input);
    };
    const notices = () => b.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "notifications.message"));
    return { ...b, said, write, notices };
  }

  test("what an issue already had comes in at its time and tells nobody, what is said later does", async () => {
    const b = await talk();
    const issue = b.gh.add({ title: "Slow login" });
    b.gh.say(issue.id, "Seen on **staging**", "bia-dev", new Date("2026-01-05T10:00:00Z"));
    b.gh.say(issue.id, "Same here", "stranger", new Date("2026-01-06T10:00:00Z"));
    await b.pass();
    const first = await b.said("Slow login");
    expect(first.map((m) => [m.authorType, m.authorUserId, m.body])).toEqual([
      ["person", b.bia, "Seen on **staging**"],
      ["app", null, "Same here"],
    ]);
    expect(first[0]?.createdAt.toISOString()).toStartWith("2026-01-05T10:00:00");
    expect(first[1]?.meta).toMatchObject({ app: { name: "GitHub", sender: "stranger" }, readOutside: true });
    expect(await b.notices()).toHaveLength(0);
    const { unreadTaskConversations } = await import("../src/threads");
    expect(await unreadTaskConversations(b.db, b.bia, b.orgId)).toEqual([]);
    const [ada] = await b.db.select().from(schema.agents).where(eq(schema.agents.orgId, b.orgId)).limit(1);
    b.gh.say(issue.id, `@ana-dev can you look? @${ada?.handle ?? "ada"} too <!-- hidden -->`);
    await b.pass();
    const last = (await b.said("Slow login")).at(-1);
    const owner = await b.db
      .select({ handle: schema.organizationMembers.handle })
      .from(schema.organizationMembers)
      .where(eq(schema.organizationMembers.userId, b.ana));
    expect(last?.body).toBe(`@${owner[0]?.handle} can you look? @${ada?.handle ?? "ada"} too`);
    expect(last).toMatchObject({ mentionedUserIds: [b.ana], mentionedAgentIds: [], origin: "surface" });
    expect(await b.notices()).toHaveLength(1);
    expect(await b.db.select().from(schema.agentRuns)).toHaveLength(0);
    const reads = b.gh.calls.filter((c) => c === "TeamComments").length;
    await b.pass();
    expect(b.gh.calls.filter((c) => c === "TeamComments")).toHaveLength(reads);
    expect(await b.said("Slow login")).toHaveLength(3);
  });

  test("edited and deleted on GitHub, it is here; deleted here, it stays there and doesn't come back", async () => {
    const b = await talk();
    const issue = b.gh.add({ title: "Slow login" });
    await b.pass();
    const one = b.gh.say(issue.id, "Tpyo");
    const two = b.gh.say(issue.id, "Another", "stranger");
    await b.pass();
    Object.assign(one, { body: "Typo", updatedAt: new Date(Date.now() + 5000).toISOString() });
    await b.pass();
    expect((await b.said("Slow login")).map((m) => [m.body, !!m.editedAt])).toEqual([
      ["Typo", true],
      ["Another", false],
    ]);
    b.gh.comments.splice(b.gh.comments.indexOf(two), 1);
    await b.pass();
    const left = await b.said("Slow login");
    expect(left.map((m) => m.body)).toEqual(["Typo"]);
    const { reviseMessage } = await import("../src/message-history");
    const change = { version: left[0]?.editedAt?.toISOString() ?? "", body: "Mine", attachments: [], notify: false };
    await expect(
      reviseMessage({ db: b.db, pubsub: f.pubsub }, b.bia, b.orgId, left[0]?.id ?? "", change),
    ).rejects.toThrow();
    await deleteMessage({ db: b.db, pubsub: f.pubsub }, b.bia, b.orgId, left[0]?.id ?? "");
    b.gh.say(issue.id, "News");
    await b.pass();
    expect((await b.said("Slow login")).map((m) => m.body)).toEqual(["News"]);
    expect(b.gh.comments.map((c) => c.body)).toEqual(["Typo", "News"]);
  });

  test("only what someone chooses goes to GitHub, once, with who wrote it, and follows their changes", async () => {
    const b = await talk();
    const issue = b.gh.add({ title: "Slow login" });
    await b.pass();
    const task = await b.named("Slow login");
    await b.write("Slow login", "Between us");
    await b.db
      .update(schema.organizationMembers)
      .set({ handle: "bia" })
      .where(eq(schema.organizationMembers.userId, b.bia));
    const sent = await b.write("Slow login", `Fixed in #${task.number}, @bia. Not @someone nor \`@types/node\``, {});
    expect(sent.meta).toMatchObject({ githubComment: { way: "out", state: "sending" } });
    b.gh.state.dropComment = true;
    await b.pass();
    await b.pass();
    expect(b.gh.comments).toHaveLength(1);
    const body = b.gh.comments[0]?.body ?? "";
    expect(body).toStartWith("**[");
    expect(body).toContain("(https://github.com/ana-dev)**");
    expect(body).toContain(`Fixed in https://github.com/acme/api/issues/${issue.number}, @bia-dev.`);
    expect(body).toContain("@\u200bsomeone");
    expect(body).toContain("`@types/node`");
    const now = await b.said("Slow login");
    expect(now).toHaveLength(2);
    expect(now[1]?.meta).toMatchObject({ githubComment: { way: "out", url: expect.stringContaining("issuecomment") } });
    expect(now[1]?.meta.githubComment).not.toHaveProperty("state");
    const { reviseMessage } = await import("../src/message-history");
    const change = { version: String(sent.createdAt), body: "Fixed", attachments: [], notify: false };
    await reviseMessage({ db: b.db, pubsub: f.pubsub }, b.ana, b.orgId, sent.id, change);
    await b.pass();
    expect(b.gh.comments[0]?.body).toContain("\n\nFixed\n\n");
    await deleteMessage({ db: b.db, pubsub: f.pubsub }, b.ana, b.orgId, sent.id);
    await b.pass();
    expect(b.gh.comments).toEqual([]);
    expect((await b.said("Slow login")).map((m) => m.body)).toEqual(["Between us"]);
  });

  test("deleted on GitHub, a message written here stays; one GitHub won't take says so", async () => {
    const b = await talk();
    const issue = b.gh.add({ title: "Slow login" });
    await b.pass();
    await b.write("Slow login", "First", {});
    await b.pass();
    b.gh.comments.length = 0;
    await b.pass();
    expect((await b.said("Slow login")).map((m) => [m.body, m.meta.githubComment])).toEqual([["First", undefined]]);
    b.gh.state.locked = true;
    await b.write("Slow login", "Second", {});
    for (let i = 0; i < 9; i++) {
      await b.db.update(schema.taskExternalComments).set({ retryAt: null });
      await b.pass();
    }
    expect((await b.said("Slow login")).at(-1)?.meta.githubComment).toEqual({ way: "out", url: null, state: "failed" });
    expect(b.gh.comments.filter((c) => c.issue === issue.id)).toEqual([]);
  });

  test("a public repository waits for a yes, and nobody outside the board nor off it can send", async () => {
    const b = await talk();
    b.gh.add({ title: "In the open", repo: "acme/open" });
    b.gh.add({ title: "Private" });
    await b.pass();
    await expect(b.write("In the open", "Hi", {})).rejects.toMatchObject({ code: "issue.board_public" });
    await b.write("In the open", "Hi", { confirmPublic: true });
    await b.pass();
    expect(b.gh.comments).toHaveLength(1);
    const at = await ensureTaskConversation(b.db, (await b.named("In the open")).id);
    expect(await getThread(b.db, b.ana, b.orgId, at.rootId)).toMatchObject({
      github: { repository: "acme/open", public: true },
    });
    await manageTeamBoard(b.deps, b.who, "pause");
    expect((await getThread(b.db, b.ana, b.orgId, at.rootId)).github).toBeNull();
    await expect(b.write("Private", "Hi", {})).rejects.toMatchObject({ code: "issue.comment_unavailable" });
  });
});

for (const route of ["direct", "assistant", "revoked", "public"] as const)
  test(`a personal MCP consultation checks both grants and the readers of a private task · ${route}`, async () => {
    const b = await delegatedBoard();
    const { db, orgId, projectId, agentId, ana } = b;
    const { pubsub } = f;
    const visibility = route === "public" ? "public" : "private";
    const viaAssistant = route === "assistant" || route === "revoked";
    let contact = { id: agentId, handle: f.agent.handle };
    if (viaAssistant) {
      const { ensureRightHand } = await import("../src/right-hand");
      await ensureRightHand(db, orgId);
      const [assistant] = await db
        .update(schema.agents)
        .set({ audienceMode: "people", audienceUserIds: [ana], consultable: false })
        .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.builtin, "right_hand")))
        .returning();
      if (!assistant) throw new Error("Missing workspace assistant");
      contact = assistant;
    }
    await db.update(schema.channels).set({ visibility }).where(eq(schema.channels.id, f.general.id));
    const external = await createExternalAgent(
      { db, pubsub, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com" },
      ana,
      orgId,
      { name: "Helper", handle: "helper", scope: "personal" },
    );
    const source = external.externalAgent.agent.id;
    const principal = await authenticateExternalAgent(db, `Bearer ${external.token}`);
    if (!principal) throw new Error("Missing agent");
    const saved = await setExternalConsultationPolicy(db, ana, orgId, source, {
      revision: null,
      canAsk: [contact.id],
      canBeAskedBy: [],
    });
    const original = await postPersonMessage({ db, pubsub }, ana, orgId, f.general.id, {
      body: "@helper track the private release for the next sprint",
    });
    await drainOutbox(db, f.handlers);
    const [event] = (await readInbox(db, orgId, source, {})).items;
    if (!event) throw new Error("Missing delivery");
    const sent = await askWorkspaceAgent({ db, pubsub, rateLimiter: createMemoryRateLimiter() }, principal, {
      request_message_id: original.id,
      wake_id: event.wake_id,
      agent: contact.handle,
      question: "Create the private release task, assign it to Ana and set sprint 4.",
      idempotency_key: "one-task",
    });
    const [privateQuestion] = await db
      .select()
      .from(schema.agentConsultations)
      .where(eq(schema.agentConsultations.id, sent.consultation_id));
    if (!privateQuestion?.targetRunId) throw new Error("Missing native run");
    async function start(id: string) {
      const [run] = await db
        .update(schema.agentRuns)
        .set({ status: "running" })
        .where(eq(schema.agentRuns.id, id))
        .returning();
      if (!run) throw new Error("Missing native run");
      return run;
    }
    let run = await start(privateQuestion.targetRunId);
    if (viaAssistant) {
      // Only the assistant is on the external list. It uses its own agent tool to ask the project agent.
      const { createAskAgentToolSource } = await import("../src/consultations");
      const ctx = {
        db,
        orgId,
        runId: run.id,
        agentId: contact.id,
        channelId: run.channelId,
        threadRootId: run.threadRootId,
        triggerMessageId: run.triggerMessageId,
      };
      const ask = (await createAskAgentToolSource().tools(ctx)).find((t) => t.name === "ask_agent");
      if (!ask) throw new Error("Missing assistant tool");
      const result = await ask.execute({ agent: f.agent.handle, question: privateQuestion.question }, ctx);
      expect(result.isError, result.content).not.toBe(true);
      const [next] = await db
        .select()
        .from(schema.agentConsultations)
        .where(
          and(eq(schema.agentConsultations.askerRunId, run.id), eq(schema.agentConsultations.targetAgentId, agentId)),
        );
      if (!next?.targetRunId) throw new Error("Missing project agent run");
      run = await start(next.targetRunId);
    }
    expect(run.agentId).toBe(agentId);
    const actor = {
      type: "agent" as const,
      agentId,
      channelId: run.channelId,
      runId: run.id,
      triggerMessageId: run.triggerMessageId,
    };
    await b.pass();
    const [project] = await listIssueSprints(db, ana, orgId);
    const sprintId = project?.sprints.find((s) => s.name === "Sprint 4")?.id;
    if (!sprintId) throw new Error("Missing sprint");
    const make = () =>
      createIssue(b.deps, actor, orgId, {
        title: "Track release",
        projectId,
        sprintId,
        assignees: [{ type: "person", id: ana }],
      });
    await b.switchAgent(true);
    await expect(make()).rejects.toThrow();
    await b.allow(["create", "assign", "sprint"]);
    if (route === "revoked")
      await setExternalConsultationPolicy(db, ana, orgId, source, {
        revision: saved.revision,
        canAsk: [],
        canBeAskedBy: [],
      });
    if (visibility === "public" || route === "revoked") {
      await expect(make()).rejects.toThrow();
      expect(await b.audit()).toHaveLength(0);
      expect(b.gh.issues).toHaveLength(0);
      return;
    }
    const task = await make();
    expect(await b.audit()).toMatchObject([
      { actorId: agentId, onBehalfOfUserId: ana, runId: run.id, targetId: task.id },
    ]);
    await db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
    await b.pass();
    expect(b.gh.issues).toMatchObject([{ repo: "acme/api", title: "Track release", assignees: ["ana-dev"] }]);
    const [created] = b.gh.issues;
    if (!created) throw new Error("Expected a GitHub issue");
    expect(b.gh.cardOf(created)?.fields).toMatchObject({ "F-sprint": "soon" });
    await b.pass();
    expect(b.gh.issues).toHaveLength(1);
  });
