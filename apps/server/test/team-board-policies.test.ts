import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHttpApi } from "@agenteschat/client/api/http-client";
import { and, eq, schema } from "@agenteschat/db";
import { type TeamBoardAgents, taskDelegation } from "@agenteschat/engine";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
let owner: Browser;
let member: Browser;
let ownerId: string;
let orgId: string;
let agentId: string;
let projectId: string;

type Delegation = { enabled: boolean; revision: string };
const { agents, auditLog, projectIntegrations: configs } = schema;

const root = () => `/api/app/organizations/${orgId}`;
const agentPath = (id = agentId) => `${root()}/agents/${id}/task-delegation`;
const boardPath = (id = projectId) => `${root()}/issue-projects/${id}/github-team/agents`;
const put = (path: string, json: unknown, as = owner) => as(path, { method: "PUT", json });
const read = async <T>(path: string) => {
  const res = await owner(path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};
const board = () => read<TeamBoardAgents>(boardPath());
const onBoard = async (id = agentId) => {
  const found = (await board()).agents.find((a) => a.agentId === id);
  if (!found) throw new Error("the agent isn't listed");
  return found;
};
const turn = async (enabled: boolean, id = agentId) => {
  const res = await put(agentPath(id), { enabled, revision: (await read<Delegation>(agentPath(id))).revision });
  expect(res.status).toBe(200);
  return (await res.json()) as Delegation;
};
const grant = async (over: Record<string, unknown> = {}) =>
  put(boardPath(), {
    agentId,
    revision: (await onBoard()).revision,
    repositoryIds: ["R-api"],
    actions: ["create", "status"],
    ...over,
  });
const delegated = () => taskDelegation(t.db, orgId, agentId, projectId);

const connect = (id = projectId, org = orgId) =>
  t.db.insert(configs).values({
    orgId: org,
    projectId: id,
    provider: "github-team",
    connectionId: "7",
    remoteProject: `board-${id}`,
    mode: "two-way",
    state: "active",
    settings: {
      actorId: ownerId,
      audience: { roleIds: [], userIds: [ownerId] },
      repositories: [
        { id: "R-api", name: "acme/api", private: true },
        { id: "R-web", name: "acme/web", private: true },
        { id: "R-open", name: "acme/open", private: false },
      ],
      defaultRepository: "R-api",
    },
  });
const disconnect = () => t.db.delete(configs).where(eq(configs.projectId, projectId));

/** Another agent of the workspace: made like the seeded one, then changed as each case needs. */
async function anotherAgent(handle: string, set: Partial<typeof agents.$inferInsert> = {}) {
  const [row] = await t.db
    .insert(agents)
    .values({ orgId, name: handle, handle, model: "claude-sonnet-5-5", ...set })
    .returning({ id: agents.id });
  if (!row) throw new Error("no agent");
  return row.id;
}

// No GitHub App in this server's settings: everything here works without one.
beforeAll(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  owner = browser(t);
  ownerId = ((await (await signUp(owner, "owner@example.com")).json()) as { user: { id: string } }).user.id;
  ({ orgId, agentId } = await seedOrg(owner));
  member = await joinByInvitation(t, owner, orgId, "member@example.com");
});
afterAll(() => t.close());

beforeEach(async () => {
  await t.db.delete(schema.agentTaskDelegations);
  await t.db.delete(configs);
  projectId = Bun.randomUUIDv7();
  await t.db.insert(schema.issueProjects).values({ orgId, id: projectId, name: `Shop ${projectId}` });
  await connect();
});

describe("what an agent may change on a project shared from GitHub", () => {
  test("nothing until both controls are on, then exactly what was chosen", async () => {
    const before = await board();
    expect(before.repositories).toEqual([
      { id: "R-api", name: "acme/api", private: true },
      { id: "R-web", name: "acme/web", private: true },
    ]);
    expect(before.agents).toEqual([
      { agentId, name: "Dev", enabled: false, revision: expect.any(String), repositoryIds: [], actions: [] },
    ]);
    expect((await grant()).status).toBe(400);
    expect(await turn(true)).toEqual({ enabled: true, revision: expect.any(String) });
    expect(await delegated()).toBeNull();

    const saved = await grant({ actions: ["status", "create"] });
    expect(saved.status).toBe(200);
    const [listed] = ((await saved.json()) as TeamBoardAgents).agents;
    expect(listed).toMatchObject({ enabled: true, repositoryIds: ["R-api"], actions: ["create", "status"] });
    expect(await delegated()).toEqual({
      repositoryIds: ["R-api"],
      actions: ["create", "status"],
      revision: listed?.revision as string,
    });
    const audit = await t.db
      .select({ action: auditLog.action, details: auditLog.details })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.targetId, projectId)));
    expect(audit).toEqual([
      {
        action: "github.team_board_agent",
        details: { agentId, repositoryIds: ["R-api"], actions: ["create", "status"] },
      },
    ]);
  });

  test("the app client can grant, read back and revoke access, and a stale editor cannot restore it", async () => {
    const app = (as: Browser) =>
      createHttpApi({
        fetch: (path, { method, body, headers }) =>
          as(path, {
            method,
            body,
            headers: Object.fromEntries(new Headers(headers)),
          }),
      });
    const { agents, issues } = app(owner);
    const current = await agents.taskDelegation?.(orgId, agentId);
    if (!current || !agents.setTaskDelegation || !issues.taskAgents || !issues.setTaskAgent)
      throw Error("Missing task controls");
    const enabled = await agents.setTaskDelegation(orgId, agentId, { ...current, enabled: true });
    expect(enabled.enabled).toBe(true);
    const from = (await issues.taskAgents(orgId, projectId)).agents.find((a) => a.agentId === agentId);
    if (!from) throw Error("Agent missing from connected project");
    const edit = { agentId, revision: from.revision, repositoryIds: ["R-api"], actions: ["edit" as const] };
    await issues.setTaskAgent(orgId, projectId, edit);
    const saved = (await issues.taskAgents(orgId, projectId)).agents.find((a) => a.agentId === agentId);
    expect(saved).toMatchObject({ enabled: true, repositoryIds: ["R-api"], actions: ["edit"] });
    if (!saved) throw Error("No permissions");
    await expect(app(member).issues.taskAgents?.(orgId, projectId)).rejects.toMatchObject({ status: 403 });
    await issues.setTaskAgent(orgId, projectId, { agentId, revision: saved.revision, repositoryIds: [], actions: [] });
    await expect(issues.setTaskAgent(orgId, projectId, { ...edit, revision: saved.revision })).rejects.toMatchObject({
      status: 409,
    });
    expect(await delegated()).toBeNull();
  });

  test("only an administrator reads or changes it", async () => {
    const { revision } = await read<Delegation>(agentPath());
    const there = await onBoard();
    expect((await member(agentPath())).status).toBe(403);
    expect((await member(boardPath())).status).toBe(403);
    expect((await put(agentPath(), { enabled: true, revision }, member)).status).toBe(403);
    const save = { agentId, revision: there.revision, repositoryIds: [], actions: [] };
    expect((await put(boardPath(), save, member)).status).toBe(403);
    expect((await browser(t)(boardPath())).status).toBe(401);
  });

  test("another workspace's agent and project are not found, and its administrator gets nothing here", async () => {
    const other = browser(t);
    await signUp(other, `other-${projectId}@example.com`);
    const theirs = await seedOrg(other);
    const theirProject = Bun.randomUUIDv7();
    await t.db.insert(schema.issueProjects).values({ orgId: theirs.orgId, id: theirProject, name: "Theirs" });
    await connect(theirProject, theirs.orgId);
    await turn(true);

    expect((await other(boardPath())).status).toBe(403);
    expect((await other(agentPath())).status).toBe(403);
    expect((await owner(boardPath(theirProject))).status).toBe(404);
    expect((await owner(agentPath(theirs.agentId))).status).toBe(404);
    expect((await grant({ agentId: theirs.agentId })).status).toBe(404);
    expect(await taskDelegation(t.db, orgId, theirs.agentId, projectId)).toBeNull();
    expect(await taskDelegation(t.db, orgId, agentId, theirProject)).toBeNull();
  });

  test("personal, built-in, private and archived agents can't be let in", async () => {
    const personal = await anotherAgent("mine", {
      scope: "personal",
      ownerUserId: ownerId,
      audienceMode: "owner",
      consultable: false,
    });
    expect((await owner(agentPath(personal))).status).toBe(404);
    const refused = [
      await anotherAgent("private", { ownerUserId: ownerId, audienceMode: "owner" }),
      await anotherAgent("gone", { archivedAt: new Date() }),
    ];
    const [hand] = await t.db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.builtin, "right_hand")));
    refused.push(hand?.id ?? (await anotherAgent("hand", { builtin: "right_hand" })));
    for (const id of refused) {
      const { revision } = await read<Delegation>(agentPath(id));
      expect((await put(agentPath(id), { enabled: true, revision })).status).toBe(400);
    }
    expect((await board()).agents.map((a) => a.agentId)).toEqual([agentId]);
  });

  test("refuses repositories that aren't private ones of the project, and malformed or repeated choices", async () => {
    await turn(true);
    for (const wrong of [
      { repositoryIds: ["R-open"] },
      { repositoryIds: ["R-api", "R-made-up"] },
      { repositoryIds: ["R-api", "R-api"] },
      { actions: ["create", "create"] },
      { actions: ["delete"] },
      { actions: [] },
      { repositoryIds: [] },
      { extra: true },
    ])
      expect((await grant(wrong)).status, JSON.stringify(wrong)).toBe(400);
    expect(await delegated()).toBeNull();
  });

  test("a save made from what someone already changed is refused, also at the same moment", async () => {
    const old = await read<Delegation>(agentPath());
    await turn(true);
    expect((await put(agentPath(), { enabled: true, revision: old.revision })).status).toBe(409);

    const { revision } = await onBoard();
    const both = await Promise.all([grant({ revision }), grant({ revision, actions: ["close"] })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const first = await onBoard();
    expect((await grant({ repositoryIds: [], actions: [] })).status).toBe(200);
    // The same choice again is a new permission: what was prepared under the first one stays refused.
    expect((await grant({ repositoryIds: first.repositoryIds, actions: first.actions })).status).toBe(200);
    expect((await delegated())?.revision).not.toBe(first.revision);
    expect((await grant({ revision: first.revision })).status).toBe(409);
  });

  test("taking it away works with the sync paused and an agent that is private again; giving doesn't", async () => {
    await turn(true);
    await grant();
    await t.db.update(configs).set({ state: "paused" }).where(eq(configs.projectId, projectId));
    expect(await delegated()).toBeNull();
    expect((await grant({ actions: ["close"] })).status).toBe(400);
    await t.db.update(agents).set({ audienceMode: "owner", ownerUserId: ownerId }).where(eq(agents.id, agentId));
    try {
      expect(await onBoard()).toMatchObject({ enabled: false, repositoryIds: ["R-api"] });
      const revoked = await grant({ repositoryIds: [], actions: [] });
      expect(revoked.status).toBe(200);
      expect(((await revoked.json()) as TeamBoardAgents).agents).toEqual([]);
      expect((await turn(false)).enabled).toBe(false);
    } finally {
      await t.db.update(agents).set({ audienceMode: "everyone", ownerUserId: null }).where(eq(agents.id, agentId));
    }
    await t.db.update(configs).set({ state: "active" }).where(eq(configs.projectId, projectId));
    expect(await delegated()).toBeNull();
  });

  test("turning the agent off and on, or archiving it and back, brings no project's permission back", async () => {
    await turn(true);
    await grant();
    const before = (await delegated())?.revision as string;
    await turn(false);
    expect(await delegated()).toBeNull();
    await turn(true);
    expect(await delegated()).toBeNull();
    expect(await onBoard()).toMatchObject({ enabled: true, repositoryIds: [], actions: [] });
    expect((await grant({ revision: before })).status).toBe(409);

    await grant();
    expect(await delegated()).not.toBeNull();
    expect((await owner(`${root()}/agents/${agentId}/archive`, { json: {} })).ok).toBe(true);
    expect(await delegated()).toBeNull();
    expect((await owner(`${root()}/agents/${agentId}/unarchive`, { json: {} })).ok).toBe(true);
    expect(await read<Delegation>(agentPath())).toMatchObject({ enabled: false });
    expect(await delegated()).toBeNull();
  });

  test("disconnecting ends it: connected again, nobody has it and an old form saves nothing", async () => {
    await turn(true);
    const untouched = (await onBoard()).revision;
    await grant();
    const granted = (await onBoard()).revision;
    await disconnect();
    expect((await owner(boardPath())).status).toBe(404);
    expect(await delegated()).toBeNull();
    await connect();
    expect(await delegated()).toBeNull();
    expect(await onBoard()).toMatchObject({ repositoryIds: [], actions: [] });
    for (const revision of [untouched, granted]) expect((await grant({ revision })).status).toBe(409);
    expect((await grant()).status).toBe(200);
  });
});
