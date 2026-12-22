import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { and, eq, schema, sql } from "@agenteschat/db";
import { authorizeGitHubPreview, beginGitHubPreview } from "../src/git/github-preview-grants";
import { deleteIssue } from "../src/issue-deletion";
import { createIssue, getIssue, listIssues, setIssueAudience, updateIssue } from "../src/issues";
import { wakeProjectSync } from "../src/project-sync-worker";
import {
  connectTeamBoard,
  manageTeamBoard,
  matchTeamBoard,
  planTeamBoard,
  type TeamBoardChoice,
  teamBoardStatus,
} from "../src/team-board-connect";
import { runTeamBoards } from "../src/team-board-sync";
import { addMember, setup } from "./fixtures";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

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
const STATUS = ["Backlog", "Blocked", "Todo", "In Progress", "Done"].map((name) => ({ id: `s-${name}`, name }));
const PRIORITY = ["Low", "Medium", "Hight", "Maximum"].map((name) => ({ id: `p-${name}`, name }));

/** GitHub as the engine sees it: issues, one project and its cards, kept in memory. */
function fakeGithub() {
  const issues: Remote[] = [];
  const cards = new Map<string, { issue: string; fields: Record<string, string>; archived?: boolean }>();
  const calls: string[] = [];
  const state = {
    /** The answer of the next "create an issue" never arrives, though GitHub made it. */
    dropCreate: false,
    refuse: null as number | null,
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
        nodes: [{}, ...Object.entries(card.fields).map(([f, optionId]) => ({ optionId, field: { id: f } }))],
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
        {
          id: "F-sprint",
          name: "Sprint",
          dataType: "ITERATION",
          configuration: {
            iterations: [
              { id: "past", startDate: "2020-01-06", duration: 7 },
              {
                id: "now",
                startDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
                duration: 7,
              },
            ],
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
          case "TeamPeople":
            return data({ node: { assignableUsers: { pageInfo: { hasNextPage: false }, nodes: USERS } } });
          case "TeamOpen": {
            const open = [...cards.keys()].filter(
              (id) => item(id)?.content.state === "OPEN" && !cards.get(id)?.archived,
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
            return data({ addProjectV2ItemById: { item: { id, content: { id: v.content } } } });
          }
          case "TeamField": {
            const { itemId, fieldId, value } = v.input;
            const card = cards.get(itemId);
            if (card) card.fields[fieldId] = value.singleSelectOptionId ?? value.iterationId;
            return data({ updateProjectV2ItemFieldValue: { projectV2Item: { id: itemId } } });
          }
        }
        throw Error(`unexpected ${op ?? path}`);
      },
      { preconnect: () => {} },
    ) as typeof fetch,
  };
  const cardOf = (issue: Remote) => [...cards.values()].find((c) => c.issue === issue.id);
  return { issues, cards, calls, state, add, http, cardOf };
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

  test("joining the role shows every task, leaving it hides them", async () => {
    const b = await board();
    b.gh.add({ title: "A" });
    await b.pass();
    const roles = schema.organizationMemberRoles;
    await b.db.insert(roles).values({ orgId: b.orgId, userId: b.eva, roleId: b.roleId });
    await b.db.delete(roles).where(and(eq(roles.userId, b.bia), eq(roles.roleId, b.roleId)));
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
