import { managePrivateSync } from "../src/git/github-private-sync";

async function disconnect(deps: Parameters<typeof managePrivateSync>[0], ctx: Parameters<typeof managePrivateSync>[1]) {
  const status = await managePrivateSync(deps, ctx, { action: "status" });
  if (!status) throw Error("no connection");
  await managePrivateSync(deps, ctx, { action: "disconnect", revision: status.revision });
}

import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import {
  authorizeGitHubPreview,
  beginGitHubPreview,
  changeGitHubPreviews,
  revokeGitHubPreview,
  updatePrivateProjectTitle,
  writePrivateProject,
} from "../src/git/github-preview-grants";
import { projectQueries } from "../src/git/github-project-read-queries";
import { projectPageQuery } from "../src/git/github-projects";
import { addMember, setup } from "./fixtures";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const app = () => ({
  appId: "12",
  clientId: "app",
  privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
});
async function fixture() {
  const f = await setup();
  const {
    db,
    keyWrapper: wrapper,
    org: { id: orgId },
    owner: { id: actorId },
  } = f;
  await db.insert(schema.accounts).values({
    id: crypto.randomUUID(),
    accountId: "42",
    providerId: "github",
    userId: actorId,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(schema.githubAppInstallations).values({
    orgId,
    installationId: 11,
    accountLogin: "educup",
    accountType: "Organization",
    createdByUserId: actorId,
  });
  const projectId = crypto.randomUUID();
  await db.insert(schema.issueProjects).values({ orgId, id: projectId, name: "Pilot" });
  const input = {
    orgId,
    actorId,
    installation: "11",
    number: 3,
    remoteProject: "P",
    issueId: "I",
    url: "https://github.com/educup/repo/issues/1",
    expectedTitle: "Private",
    title: "New private title",
    confirm: true as const,
  };
  const repo = {
    id: "R",
    viewerPermission: "WRITE",
    nameWithOwner: "educup/repo",
    visibility: "PRIVATE",
    isArchived: false,
  };
  const issue = {
    id: "I",
    url: input.url,
    title: input.expectedTitle,
    __typename: "Issue",
    state: "OPEN",
    repository: repo,
    viewerCanUpdate: true,
    locked: false,
  };
  const state = {
    selected: true,
    installedPrivate: true,
    switchedPublic: false,
    large: false,
    secondPage: false,
    publicProject: false,
    changed: false,
    revoke: false,
    lostResponse: false,
    assigned: false,
    applyThenDrop: false,
    removeAccess: false,
    loseAttachment: false,
  };
  const writes: unknown[] = [];
  const http = {
    apiUrl: "https://api.github.test",
    fetch: Object.assign(
      async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const path = String(url);
        if (path.endsWith("/login/oauth/access_token")) return Response.json({ access_token: "reader" });
        if (path.endsWith("/access_tokens"))
          return Response.json({ token: "team", expires_at: new Date(Date.now() + 3600000).toISOString() });
        const row = {
          node_id: "R",
          owner: { login: "educup" },
          full_name: repo.nameWithOwner,
          visibility: state.installedPrivate ? "private" : "public",
          archived: false,
          has_issues: true,
        };
        if (path.includes("/installation/repositories?")) return Response.json({ total_count: 1, repositories: [row] });
        if (path.includes("/user/installations/11/repositories?"))
          return Response.json({ repositories: state.selected ? [row] : [] });
        if (path.endsWith("/user")) return Response.json({ id: 42, login: "test" });
        const { query, variables } = JSON.parse(String(init?.body));
        if (query === projectPageQuery && state.large) {
          const page = Number(variables.cursor ?? 0);
          return Response.json({
            data: {
              organization: {
                projectV2: {
                  id: "P",
                  public: false,
                  items: {
                    pageInfo: { hasNextPage: page < 41, endCursor: String(page + 1) },
                    nodes: Array.from({ length: 25 }, (_, n) => {
                      const id = n === 0 ? "shared" : String(25 * page + n);
                      return {
                        id: "card" + id,
                        content: { ...issue, id, url: issue.url + id, state: id === "1049" ? issue.state : "CLOSED" },
                      };
                    }),
                  },
                },
              },
            },
          });
        }
        if (query === projectPageQuery)
          return Response.json({
            data: {
              organization: {
                projectV2: {
                  id: "P",
                  public: state.publicProject,
                  items:
                    state.secondPage && !variables.cursor
                      ? { nodes: [], pageInfo: { hasNextPage: true, endCursor: "page2" } }
                      : { nodes: [{ id: "PI", content: issue }], pageInfo: { hasNextPage: false } },
                },
              },
            },
          });
        if (query === projectQueries.PrivateRepositories) {
          if (state.revoke) await revokeGitHubPreview(db, orgId, actorId);
          return Response.json({ data: { nodes: [repo] } });
        }
        if (query.startsWith("query WriteDestination(")) {
          return Response.json({
            data: {
              organization: { projectV2: { id: "P", public: false } },
              repository: { ...repo, visibility: state.switchedPublic ? "PUBLIC" : "PRIVATE", hasIssuesEnabled: true },
              issue,
            },
          });
        }
        if (query === projectQueries.PrivateDetails) {
          const page = { nodes: [], pageInfo: { hasNextPage: false, hasPreviousPage: false } };
          const project = { id: "P", public: state.publicProject, fields: page };
          return Response.json({
            data: {
              organization: { projectV2: project },
              repository: { ...repo, labels: page, assignableUsers: { ...page, nodes: [{ id: "U", login: "test" }] } },
              item: {
                id: "PI",
                project,
                isArchived: false,
                fieldValues: page,
                content: {
                  ...issue,
                  updatedAt: "2026-01-01",
                  body: "before",
                  labels: page,
                  assignees: { ...page, nodes: state.assigned ? [{ id: "U", login: "test" }] : [] },
                  comments: page,
                },
              },
            },
          });
        }
        if (query.startsWith("mutation ") && !query.startsWith("mutation EditPrivateTitle")) {
          writes.push({ token: new Headers(init?.headers).get("authorization"), variables });
          if (query.includes("EditPrivateState")) issue.state = variables.input.state;
          if (state.loseAttachment && query.includes("AttachPrivateIssue")) throw Error("lost");
          if (state.applyThenDrop) {
            state.assigned = true;
            if (state.removeAccess) state.selected = false;
            throw Error("lost after commit");
          }
          if (state.lostResponse) throw Error("lost");
          if (query.includes("CreatePrivateIssue")) return Response.json({ data: { createIssue: { issue } } });
          if (query.includes("AttachPrivateIssue"))
            return Response.json({
              data: { addProjectV2ItemById: { item: { project: { id: "P", public: false }, content: issue } } },
            });
          if (query.includes("PostPrivateComment"))
            return Response.json({
              data: { addComment: { commentEdge: { node: { id: "C", url: issue.url + "#issuecomment-1" } } } },
            });
          return Response.json({ data: { updateIssue: { issue } } });
        }
        if (query.startsWith("query PrivateTitle("))
          return Response.json({ data: { node: state.changed ? { ...issue, title: "Edited elsewhere" } : issue } });
        if (query.startsWith("mutation EditPrivateTitle(")) {
          writes.push({ token: new Headers(init?.headers).get("authorization"), variables, redirect: init?.redirect });
          issue.title = variables.title;
          if (state.lostResponse) throw Error("private detail");
          return Response.json({ data: { updateIssue: { issue } } });
        }
        throw Error("Unexpected call");
      },
      { preconnect: fetch.preconnect },
    ),
  };
  const nonce = await beginGitHubPreview(db, orgId, actorId);
  expect(
    await authorizeGitHubPreview(
      { db, wrapper, http },
      { clientId: "app", clientSecret: "secret" },
      orgId,
      actorId,
      "code",
      nonce ?? "",
    ),
  ).toBeTrue();
  const edit = (overrides: Partial<typeof input> = {}) =>
    updatePrivateProjectTitle(db, { app, http }, wrapper, { ...input, ...overrides });
  const write = (data: import("@agenteschat/live/github").PrivateWrite) =>
    writePrivateProject(db, { app, http }, wrapper, { orgId, actorId, projectId, ...data });
  return { f, edit, state, writes, issue, input, write, projectId, deps: { db, access: { app, http }, wrapper } };
}
test("private title edits require explicit confirmation, current personal access and a private target in both views", async () => {
  const { f, edit, state, issue, writes } = await fixture();
  try {
    const denied = async (overrides?: Parameters<typeof edit>[0]) =>
      expect(edit(overrides)).rejects.toThrow("project.denied");
    await denied({ confirm: undefined });
    await denied({ title: "bad\ntitle" });
    await denied({ url: "https://github.com/educup/repo/issues/2" });
    await denied({ remoteProject: "other" });
    issue.viewerCanUpdate = false;
    await denied();
    issue.viewerCanUpdate = true;
    issue.repository.visibility = "PUBLIC";
    await denied();
    issue.repository.visibility = "PRIVATE";
    state.publicProject = true;
    await denied();
    state.publicProject = false;
    state.installedPrivate = false;
    await denied();
    state.installedPrivate = true;
    state.selected = false;
    await denied();
    state.selected = true;
    state.revoke = true;
    await denied();
    await denied();
    expect(writes).toHaveLength(0);
  } finally {
    await f.close();
  }
});
test("private edits reject stale copies, write only as the viewer and never create a workspace task", async () => {
  const { f, edit, state, issue, writes, input } = await fixture();
  try {
    state.changed = true;
    await expect(edit()).rejects.toThrow("project.stale");
    state.changed = false;
    const results = await Promise.allSettled([edit(), edit()]);
    expect(results.filter((r) => r.status === "fulfilled")).toEqual([
      { status: "fulfilled", value: { updated: true } },
    ]);
    expect(issue.title).toBe(input.title);
    await expect(edit()).rejects.toThrow("project.stale");
    expect(writes).toEqual([{ token: "Bearer reader", variables: { id: "I", title: input.title }, redirect: "error" }]);
    expect(await f.db.select().from(schema.issues)).toHaveLength(0);
    state.lostResponse = true;
    await expect(edit({ expectedTitle: input.title, title: "Again" })).resolves.toEqual({ updated: true });
    expect(writes).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test("private delivery uses the viewer, compares one field and never replays an ambiguous comment", async () => {
  const { f, write, state, writes, input } = await fixture();
  try {
    const body = {
      ...input,
      operationId: crypto.randomUUID(),
      change: { kind: "body" as const, before: "before", value: "secret update" },
    };
    await expect(
      write({ ...body, operationId: crypto.randomUUID(), change: { ...body.change, before: "stale" } }),
    ).rejects.toThrow("project.stale");
    expect(writes).toHaveLength(0);
    await write(body);
    await write(body);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      token: "Bearer reader",
      variables: { input: { id: "I", body: "secret update" } },
    });
    const comment = {
      ...input,
      operationId: crypto.randomUUID(),
      change: { kind: "comment" as const, value: "secret comment" },
    };
    state.lostResponse = true;
    await expect(write(comment)).rejects.toThrow("project.unconfirmed");
    state.lostResponse = false;
    await expect(write(comment)).rejects.toThrow("project.unconfirmed");
    expect(writes).toHaveLength(2);
    const events = await f.db.select().from(schema.projectSyncEvents);
    expect(JSON.stringify(events)).not.toMatch(/secret|educup\/repo|reader/);
    await revokeGitHubPreview(f.db, input.orgId, input.actorId);
    await expect(write({ ...comment, operationId: crypto.randomUUID() })).rejects.toThrow("project.denied");
    expect(writes).toHaveLength(2);
  } finally {
    await f.close();
  }
});
test("private creation checks the selected repository and binds only the returned issue once", async () => {
  const { f, write, state, writes, input } = await fixture();
  try {
    const create = {
      installation: "11",
      number: 3,
      remoteProject: "P",
      confirm: true as const,
      operationId: crypto.randomUUID(),
      change: { kind: "create" as const, repositoryId: "R", repository: "educup/repo", title: "Private", body: "" },
    };
    state.selected = false;
    await expect(write({ ...create, operationId: crypto.randomUUID() })).rejects.toThrow();
    state.selected = true;
    await expect(
      write({ ...create, operationId: crypto.randomUUID(), change: { ...create.change, repository: "other/repo" } }),
    ).rejects.toThrow();
    expect(writes).toHaveLength(0);
    state.switchedPublic = true;
    await expect(write({ ...create, operationId: crypto.randomUUID() })).rejects.toThrow("project.denied");
    expect(writes).toHaveLength(0);
    state.switchedPublic = false;
    state.loseAttachment = true;
    await write(create);
    await write({ ...create, operationId: create.operationId.toUpperCase() });
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({
      token: "Bearer reader",
      variables: { input: { repositoryId: "R", title: input.expectedTitle } },
    });
    expect(writes[1]).toMatchObject({
      token: "Bearer reader",
      variables: { input: { projectId: "P", contentId: "I" } },
    });
    expect(await f.db.select().from(schema.issues)).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("a lost assignment reply requires fresh proof of the exact change without repeating the mutation", async () => {
  const { f, write, state, writes, input } = await fixture();
  try {
    const assignment = {
      ...input,
      operationId: crypto.randomUUID(),
      change: { kind: "assignees" as const, before: [], value: ["U"] },
    };
    state.lostResponse = true;
    await expect(write({ ...assignment, operationId: crypto.randomUUID() })).rejects.toThrow("project.unconfirmed");
    state.applyThenDrop = true;
    await expect(write(assignment)).resolves.toEqual({ updated: true });
    await expect(write(assignment)).resolves.toEqual({ updated: true });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ variables: { input: { id: "I", assigneeIds: ["U"] } } });
    state.assigned = false;
    state.removeAccess = true;
    await expect(write({ ...assignment, operationId: crypto.randomUUID() })).rejects.toThrow("project.denied");
    expect(writes).toHaveLength(3);
  } finally {
    await f.close();
  }
});

test("private board keeps snapshots outside workspace tasks, filters revoked access and syncs only configured repositories", async () => {
  const { configurePrivateSync, privateBoard, refreshPrivateSync } = await import("../src/git/github-private-sync");
  const { f, state, issue, input, projectId, deps } = await fixture();
  const ctx = { orgId: input.orgId, actorId: input.actorId, projectId };
  const bind = {
    installation: input.installation,
    number: input.number,
    remoteProject: input.remoteProject,
    mode: "inbound",
    agents: "inherit",
    audience: "github",
    members: [],
    repositories: ["R"],
  } as const;
  try {
    const connect = () => configurePrivateSync(deps, ctx, { ...bind, members: [], repositories: ["R"] });
    await connect();
    await expect(connect()).rejects.toThrow();
    // The same GitHub project for a second Tasks project: refused by name, the first keeps its copy.
    const second = crypto.randomUUID();
    await f.db.insert(schema.issueProjects).values({ orgId: ctx.orgId, id: second, name: "Second" });
    await expect(
      configurePrivateSync(deps, { ...ctx, projectId: second }, { ...bind, members: [], repositories: ["R"] }),
    ).rejects.toThrow("project.connected_elsewhere");
    expect((await privateBoard(deps, ctx))?.items[0]?.title).toBe("Private");
    expect(await f.db.select().from(schema.issues)).toHaveLength(0);
    await changeGitHubPreviews(f.db, ctx.orgId, ctx.actorId, { privateSyncEnabled: false });
    await expect(privateBoard(deps, ctx)).rejects.toThrow();
    await changeGitHubPreviews(f.db, ctx.orgId, ctx.actorId, { privateSyncEnabled: true });
    const status = await managePrivateSync(f.db, ctx, { action: "status" });
    if (!status) throw Error("no connection");
    await managePrivateSync(f.db, ctx, { action: "pause", revision: status.revision });
    expect((await managePrivateSync(f.db, ctx, { action: "status" }))?.state).toBe("paused");
    await expect(
      managePrivateSync(f.db, ctx, { action: "disconnect", revision: crypto.randomUUID() }),
    ).rejects.toThrow();
    await managePrivateSync(f.db, ctx, { action: "resume", revision: status.revision });
    issue.title = "Remote update";
    await f.db.update(schema.projectIntegrations).set({ nextSync: new Date(0) });
    await refreshPrivateSync(deps);
    expect((await privateBoard(deps, ctx))?.items[0]?.title).toBe(issue.title);
    state.selected = false;
    expect((await privateBoard(deps, ctx))?.items).toEqual([]);
    state.selected = true;
    await disconnect(deps.db, ctx);
    expect(await privateBoard(deps, ctx)).toBeNull();
    await configurePrivateSync(deps, ctx, { ...bind, audience: "team", members: [ctx.actorId], repositories: ["R"] });
    expect((await privateBoard(deps, ctx))?.items.length).toBe(1);
    const other = await addMember(f.db, f.org.id, "member", "Reader");
    const guest = { ...ctx, actorId: other.id };
    expect(await privateBoard(deps, guest)).toBeNull();
    await disconnect(deps.db, ctx);
    const team = { ...bind, audience: "team" as const, members: [other.id], repositories: ["R"] };
    await expect(configurePrivateSync(deps, guest, team)).rejects.toThrow();
    await configurePrivateSync(deps, ctx, team);
    expect((await privateBoard(deps, guest))?.items[0]?.title).toBe(issue.title);
    expect(await privateBoard(deps, ctx)).toBeNull();
    await disconnect(deps.db, ctx);
    await connect();
    await expect(privateBoard(deps, guest)).rejects.toThrow();
  } finally {
    await f.close();
  }
});

test("agent access follows the run owner, project mode and current repository access", async () => {
  const { configurePrivateSync, agentPrivateBoard } = await import("../src/git/github-private-sync");
  const { runContext } = await import("./mail-fixtures");
  const { f, state, input, projectId, deps, writes } = await fixture();
  try {
    const c = { orgId: f.org.id, actorId: f.owner.id, projectId };
    const ctx = await runContext(f);
    await f.db.update(schema.agents).set({ ownerUserId: f.owner.id });
    const bind = {
      installation: input.installation,
      number: input.number,
      remoteProject: input.remoteProject,
      mode: "two-way" as const,
      audience: "github" as const,
      members: [],
      repositories: ["R"],
    };
    const change = { kind: "title" as const, id: "I", before: "Private", title: "Reviewed" };
    state.secondPage = true;
    await configurePrivateSync(deps, c, { ...bind, agents: "read" });
    await expect(agentPrivateBoard(deps, ctx, projectId)).rejects.toThrow();
    await changeGitHubPreviews(f.db, c.orgId, c.actorId, { privateAgentsEnabled: true });
    expect((await agentPrivateBoard(deps, ctx, projectId))[0]?.title).toBe("Private");
    await expect(agentPrivateBoard(deps, ctx, projectId, change)).rejects.toThrow();
    await disconnect(deps.db, c);
    await configurePrivateSync(deps, c, { ...bind, agents: "disabled" });
    await expect(agentPrivateBoard(deps, ctx, projectId)).rejects.toThrow();
    await disconnect(deps.db, c);
    await configurePrivateSync(deps, c, { ...bind, agents: "inherit" });
    state.selected = false;
    await expect(agentPrivateBoard(deps, ctx, projectId, change)).rejects.toThrow();
    expect(writes).toHaveLength(0);
    state.selected = true;
    await agentPrivateBoard(deps, ctx, projectId, change);
    expect(writes).toHaveLength(1);
    const create = { kind: "create" as const, repository: "educup/repo", title: "Synthetic", body: "Testing" };
    await agentPrivateBoard(deps, ctx, projectId, create);
    await agentPrivateBoard(deps, ctx, projectId, create);
    expect(writes).toHaveLength(3);
    await agentPrivateBoard(deps, ctx, projectId, { kind: "state", id: "I", before: "Reviewed", state: "CLOSED" });
    expect(writes).toHaveLength(4);
    const sharedId = crypto.randomUUID();
    await f.db.insert(schema.issueProjects).values({ orgId: c.orgId, id: sharedId, name: "Shared" });
    await f.db.insert(schema.projectIntegrations).values({
      orgId: c.orgId,
      provider: "github-team",
      projectId: sharedId,
      connectionId: input.installation,
      remoteProject: "Team",
      mode: "two-way",
      state: "active",
      settings: { number: 4, repositories: [{ name: "educup/repo", id: "R", private: true }] },
    });
    await expect(agentPrivateBoard(deps, ctx, projectId, create)).rejects.toThrow();
    await expect(
      agentPrivateBoard(deps, ctx, projectId, { ...change, before: "Reviewed", title: "Unapproved" }),
    ).rejects.toThrow();
    expect(writes).toHaveLength(4);
    await f.db.delete(schema.issueProjects).where(eq(schema.issueProjects.id, sharedId));
    const other = await addMember(f.db, f.org.id, "member", "No access");
    await f.db.update(schema.agents).set({ ownerUserId: other.id });
    await expect(agentPrivateBoard(deps, ctx, projectId)).rejects.toThrow();
    await expect(agentPrivateBoard(deps, ctx, projectId, create)).rejects.toThrow();
    expect(writes).toHaveLength(4);
  } finally {
    await f.close();
  }
});

test("an agent keeps private issue titles out of a channel with an unauthorized reader", async () => {
  const { configurePrivateSync } = await import("../src/git/github-private-sync");
  const { runContext } = await import("./mail-fixtures");
  const { createIssueToolSource, addChannelMember } = await import("../src");
  const { RESTRICTED_HERE } = await import("../src/wiki-dm");
  const { f, input, projectId, deps } = await fixture();
  try {
    const c = { orgId: f.org.id, actorId: f.owner.id, projectId };
    const other = await addMember(f.db, f.org.id, "member", "Reader");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: other.id });
    const ctx = await runContext(f);
    await f.db.update(schema.agents).set({ ownerUserId: f.owner.id });
    await configurePrivateSync(deps, c, {
      installation: input.installation,
      number: input.number,
      remoteProject: input.remoteProject,
      mode: "inbound",
      audience: "github",
      members: [],
      repositories: ["R"],
      agents: "inherit",
    });
    await changeGitHubPreviews(f.db, c.orgId, c.actorId, { privateAgentsEnabled: true });
    const tools = await createIssueToolSource(f.artifactDeps, deps).tools(ctx);
    const list = tools.find((t) => t.name === "list_issues");
    if (!list) throw Error("missing list tool");
    const answer = await list.execute({ private_github_project: "Pilot" }, ctx);
    expect(answer.content).toBe(RESTRICTED_HERE);
    expect(JSON.stringify(answer)).not.toContain(input.url);
    const notices = (await f.db.select().from(schema.messages)).filter((m) =>
      JSON.stringify(m.meta).includes("heldFrom"),
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.channelId).not.toBe(f.general.id);
  } finally {
    await f.close();
  }
});

test("private preview exceeds 1000 cards without truncating or double counting and keeps later closures", async () => {
  const { configurePrivateSync, privateBoard } = await import("../src/git/github-private-sync");
  const { f, state, issue, input, projectId, deps } = await fixture();
  const ctx = { orgId: input.orgId, actorId: input.actorId, projectId };
  const bind = {
    installation: input.installation,
    number: input.number,
    remoteProject: input.remoteProject,
    mode: "inbound" as const,
    agents: "inherit" as const,
    audience: "github" as const,
    members: [],
    repositories: ["R"],
    scope: { kind: "active" as const },
  };
  try {
    state.large = true;
    expect(await configurePrivateSync(deps, ctx, bind, true)).toEqual({
      total: 1009,
      included: 1,
      excluded: 1008,
      past: 0,
    });
    await configurePrivateSync(deps, ctx, bind);
    issue.state = "CLOSED";
    expect((await privateBoard(deps, ctx))?.items.map((i) => i.id)).toEqual(["1049"]);
    expect(await f.db.select().from(schema.issues)).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 60000);
