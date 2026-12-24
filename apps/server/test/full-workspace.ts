import { and, type Database, eq, ne, schema, sql } from "@agenteschat/db";
import {
  createAgent,
  createCalendarEvent,
  createChannel,
  createCredential,
  createDashboard,
  createFileArtifact,
  createIntegrationApp,
  createInvitation,
  createInviteLink,
  createIssue,
  createRole,
  createRoutine,
  createWidget,
  createWikiPage,
  insertMessage,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  removeMember,
  saveSkill,
  sealSecret,
  suggestPerson,
  type ToolContext,
  updateAgent,
} from "@agenteschat/engine";
import { isExpectedError } from "../src/http/errors";
import { actionCardDeps } from "../src/routes/app/actions";
import { browser, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

/**
 * A workspace with something of every kind the right hand's catalog and the app's routes change, most of it twice
 * ("First" and "Second", so a rename can meet a name already taken), and a run of the right hand on its owner's words.
 */
export async function fullWorkspace(t: TestServer) {
  const ana = browser(t);
  await signUp(ana, "ana@example.com");
  const seeded = await seedOrg(ana);
  const orgId = seeded.orgId;
  const person = async (email: string, name: string) => {
    await joinByInvitation(t, ana, orgId, email);
    const [row] = await t.db
      .update(schema.users)
      .set({ name })
      .where(eq(schema.users.email, email))
      .returning({ id: schema.users.id });
    return row?.id ?? "";
  };
  const lia = await person("lia@example.com", "First Person");
  const nina = await person("nina@example.com", "Second Person");
  const [me] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  const owner = me?.id ?? "";
  const db = t.db;
  const pubsub = t.adapters.pubsub;
  const deps = { db, pubsub };
  const by = { type: "person" as const, userId: owner };
  const one = <T>(rows: T[]): T => {
    if (!rows[0]) throw new Error("the seed inserted nothing");
    return rows[0];
  };

  for (const name of ["First", "Second"]) {
    await createRole(db, owner, orgId, { name, permissions: [] });
    await db.insert(schema.agentGroups).values({ orgId, name });
    await createWikiPage({ db }, by, orgId, { title: name });
    await saveSkill({ db, blobs: t.engine.artifacts.blobs }, owner, orgId, {
      name: name.toLowerCase(),
      description: "Before any deploy.",
      body: "# deploy",
      metadata: {},
      source: "manual",
      files: [],
    });
    await createFileArtifact(t.engine.artifacts, by, orgId, {
      title: name,
      name: `${name}.txt`,
      bytes: new TextEncoder().encode("notes"),
    });
    await db.insert(schema.mailAccounts).values({
      orgId,
      provider: "imap",
      via: "imap",
      address: `${name.toLowerCase()}@example.com`,
      label: name,
      status: "active",
      createdByUserId: owner,
    });
    const databaseId = crypto.randomUUID();
    const sealed = await sealSecret(t.adapters.keyWrapper, "reader-password", `db-connection|${orgId}|${databaseId}`);
    await db.insert(schema.dbConnections).values({
      id: databaseId,
      orgId,
      label: name,
      host: "db.example.com",
      database: "app",
      username: "reader",
      secretCiphertext: sealed.ciphertext,
      wrappedDataKey: sealed.wrappedDataKey,
      kekId: sealed.kekId,
    });
    await createIntegrationApp({ db, keyWrappers: [t.adapters.keyWrapper] }, owner, orgId, {
      name,
      color: "teal",
      channels: [{ channelId: seeded.channelId, canPost: true }],
    });
    await db.insert(schema.oauthClients).values({
      orgId,
      issuer: `https://${name.toLowerCase()}.example.com`,
      authorizationEndpoint: "https://example.com/authorize",
      tokenEndpoint: "https://example.com/token",
      clientId: name,
      providedByPerson: true,
    });
    const connection = one(
      await db
        .insert(schema.connectorConnections)
        .values({
          orgId,
          connector: `custom:${name.toLowerCase()}`,
          label: name,
          serverUrl: `https://${name.toLowerCase()}.example.com/mcp`,
          authType: "none",
          toolPrefix: name.toLowerCase(),
          createdByUserId: owner,
          ownerUserId: name === "Second" ? owner : null,
        })
        .returning(),
    );
    await db.insert(schema.customTools).values({ orgId, connectionId: connection.id, name: "list_items" });
  }
  // One of each in the trash, to bring back.
  await createWikiPage({ db }, by, orgId, { title: "Trashed" });
  await db.update(schema.wikiPages).set({ deletedAt: new Date() }).where(eq(schema.wikiPages.title, "Trashed"));
  const trashed = await createFileArtifact(t.engine.artifacts, by, orgId, {
    title: "Trashed",
    name: "trashed.txt",
    bytes: new TextEncoder().encode("old"),
  });
  await db.update(schema.artifacts).set({ deletedAt: new Date() }).where(eq(schema.artifacts.id, trashed.id));

  const members = { visibility: "private" as const };
  await createChannel(db, owner, orgId, { name: "first", ...members });
  await createChannel(db, owner, orgId, { name: "second" });
  const old = await createChannel(db, owner, orgId, { name: "trashed" });
  await db.update(schema.channels).set({ archivedAt: new Date() }).where(eq(schema.channels.id, old.id));

  await createCredential(db, t.adapters.keyWrapper, owner, orgId, {
    provider: "openai",
    label: "First",
    apiKey: "sk-test-key-123456",
  });
  await createCredential(db, t.adapters.keyWrapper, owner, orgId, {
    provider: "openai",
    label: "Second",
    apiKey: "sk-test-key-654321",
  });
  const second = await createAgent(
    db,
    owner,
    orgId,
    {
      name: "Ops",
      handle: "ops",
      role: "Operations",
      instructions: "Answer briefly.",
      credentialId: seeded.credentialId,
    },
    { model: "claude-sonnet-5-5" },
  );
  await updateAgent(db, owner, orgId, seeded.agentId, { approvalsLevel: "risky" });

  const org = (path: string, init?: Parameters<typeof ana>[1]) => ana(`/api/app/organizations/${orgId}${path}`, init);
  const computer = { os: "darwin", arch: "arm64", hostname: "box", version: "9.9.9", protocol: 200 };
  const first = await pairComputer(t, org, computer, { name: "First" });
  await pairComputer(t, org, { ...computer, hostname: "other" }, { name: "Second" });
  for (const name of ["First", "Second"])
    await db.insert(schema.browserProfiles).values({ orgId, machineId: first.machineId, name, createdBy: owner });
  await db.insert(schema.machineAccounts).values({
    id: crypto.randomUUID(),
    orgId,
    machineId: first.machineId,
    kind: "claude_code",
    label: "First",
    status: "active",
    createdBy: owner,
  });

  await createInvitation(db, owner, orgId, { email: "invited@example.com" });
  await createInviteLink(db, t.config.AGENTES_SECRET, owner, orgId, {});
  await suggestPerson(deps, lia, orgId, { email: "asks@example.com", note: null });

  const { routines, hooks } = actionCardDeps(t.services).services ?? {};
  const routineOf = (name: string, trigger: Parameters<typeof createRoutine>[3]["trigger"]) =>
    createRoutine({ ...routines, db, pubsub, hooks: { ...routines?.hooks, ...hooks } as never }, owner, orgId, {
      name,
      agentId: seeded.agentId,
      prompt: "Sum the day up.",
      target: { type: "channel", channelId: seeded.channelId },
      trigger,
    });
  const routine = await routineOf("First", { type: "schedule", phrase: "dias úteis às 9h" });
  // Its last report, whose number a person may follow.
  const report = await insertMessage(db, {
    orgId,
    channelId: seeded.channelId,
    author: { type: "agent", agentId: seeded.agentId, runId: null, hop: 0, stretchId: null },
    body: "Orders: 12",
  });
  await db.insert(schema.routineRuns).values({
    orgId,
    routineId: routine.id,
    messageId: report.id,
    status: "reported",
    at: new Date(),
    trigger: "schedule",
  });
  const hooked = await routineOf("Second", { type: "webhook" } as never);
  const board = await createDashboard(deps, owner, orgId, {
    title: "First",
    audience: "workspace",
    editPolicy: "viewers",
  });
  await createWidget(deps, owner, orgId, board.id, {
    agentId: seeded.agentId,
    prompt: "Open orders",
    format: "auto",
    schedule: "manual",
  });
  await db.update(schema.dashboardWidgets).set({ title: "First" });
  await createIssue(deps, by, orgId, { title: "First" });
  const event = await createCalendarEvent(deps, owner, orgId, {
    title: "First",
    start: inDays(3),
    end: inDays(4),
    participants: [],
  });
  const approval = one(
    await db
      .insert(schema.approvals)
      .values({
        orgId,
        agentId: seeded.agentId,
        channelId: seeded.channelId,
        threadRootId: crypto.randomUUID(),
        toolUseId: "tool-1",
        tool: "close_ticket",
        scope: "desk:write",
        params: {},
        actionHash: "hash",
        title: "Close it",
        approveAlways: { tool: "close_ticket", actions: [] },
        runAt: new Date(inDays(1)),
        status: "approved",
        requestedByUserId: owner,
        expiresAt: new Date(inDays(2)),
      })
      .returning(),
  );
  await db.insert(schema.approvalRules).values({ orgId, agentId: seeded.agentId, tool: "open_ticket", action: "" });
  await db.insert(schema.workspaceKpis).values({
    orgId,
    userId: owner,
    name: "First",
    sourceKind: "routine",
    sourceId: routine.id,
  });

  const [lodi] = await db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  const dm = await openPersonAgentDm(db, orgId, owner, lodi.id);
  const said = await postPersonMessage(deps, owner, orgId, dm.id, { body: "arruma o workspace" });
  const [run] = await db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, said.id));
  if (!run) throw new Error("no run");
  const ctx: ToolContext = {
    db,
    orgId,
    agentId: lodi.id,
    runId: run.id,
    channelId: dm.id,
    threadRootId: run.threadRootId,
    triggerMessageId: said.id,
  };
  const talk = await postPersonMessage(deps, owner, orgId, seeded.channelId, { body: "oi" });
  // Work of an agent's to stop.
  await db.insert(schema.agentRuns).values({ ...run, id: crypto.randomUUID(), agentId: second.id, status: "queued" });
  // And work of another's that its owner stopped, to go on with.
  const stoppedId = crypto.randomUUID();
  const partial = await insertMessage(db, {
    orgId,
    channelId: seeded.channelId,
    author: { type: "agent", agentId: seeded.agentId, runId: stoppedId, hop: 0 },
    body: "Half of it.",
    meta: { canceled: { byUserId: owner } },
  });
  await db.insert(schema.agentRuns).values({
    ...run,
    id: stoppedId,
    agentId: seeded.agentId,
    channelId: seeded.channelId,
    triggerMessageId: talk.id,
    threadRootId: talk.id,
    status: "canceled",
    error: `canceled_by:${owner}`,
    transcript: { messages: [] } as never,
    replyMessageId: partial.id,
  } as never);
  return {
    ana,
    orgId,
    owner,
    lia,
    nina,
    ctx,
    agentId: seeded.agentId,
    channelId: seeded.channelId,
    routineId: routine.id,
    hookedRoutineId: hooked.id,
    eventId: event.id,
    approvalId: approval.id,
    messageId: talk.id,
  };
}

export type FullWorkspace = Awaited<ReturnType<typeof fullWorkspace>>;

const past = () => new Date();
/** What may happen between a card being written and applied, or applied and undone. */
export const meanwhile = ({
  orgId,
  owner,
  lia,
  nina,
  ctx,
}: FullWorkspace): Record<string, (db: Database) => Promise<unknown>> => ({
  "channels and agents archived": async (db) => {
    await db.update(schema.channels).set({ archivedAt: past() }).where(ne(schema.channels.kind, "dm"));
    await db.update(schema.agents).set({ archivedAt: past() }).where(ne(schema.agents.id, ctx.agentId));
  },
  "channels deleted": (db) =>
    db
      .update(schema.channels)
      .set({ archivedAt: past(), deletedAt: past() })
      .where(ne(schema.channels.id, ctx.channelId)),
  "roles deleted": (db) => db.delete(schema.orgRoles).where(eq(schema.orgRoles.kind, "custom")),
  "people left": async (db) => {
    for (const id of [lia, nina]) await removeMember(db, owner, orgId, id);
  },
  "agents deleted": (db) => db.delete(schema.agents).where(ne(schema.agents.id, ctx.agentId)),
  // Each kind of thing a card may name, gone at once: a card names one or two of them.
  "what it names was deleted": async (db) => {
    await db.delete(schema.agentGroups);
    await db.update(schema.connectorConnections).set({ revokedAt: past() });
    await db.update(schema.mailAccounts).set({ revokedAt: past() });
    await db.update(schema.dbConnections).set({ revokedAt: past() });
    await db.update(schema.providerCredentials).set({ revokedAt: past() });
    await db.delete(schema.integrationApps);
    await db.delete(schema.oauthClients);
    await db.update(schema.browserProfiles).set({ deletedAt: past() });
    await db.update(schema.machineAccounts).set({ status: "removed" });
    await db.update(schema.machines).set({ deletedAt: past() });
    await db.update(schema.wikiPages).set({ deletedAt: past() });
    await db.update(schema.artifacts).set({ deletedAt: past() });
    await db.update(schema.skills).set({ deletedAt: past() });
    await db.update(schema.routines).set({ deletedAt: past() });
    await db.update(schema.dashboards).set({ deletedAt: past() });
    await db.update(schema.calendarEvents).set({ deletedAt: past() });
    await db.delete(schema.dashboardWidgets);
    await db.delete(schema.issues);
    await db.delete(schema.workspaceKpis);
    await db.delete(schema.organizationInvitations);
    await db.delete(schema.organizationJoinRequests);
    await db.update(schema.organizationInviteLinks).set({ revokedAt: past() });
    await db.delete(schema.approvalRules);
    await db.delete(schema.approvals);
  },
  "names changed": async (db) => {
    const moved = (column: string) => sql.raw(`"${column}" || '-moved'`);
    await db
      .update(schema.orgRoles)
      .set({ name: moved("name") as never })
      .where(eq(schema.orgRoles.kind, "custom"));
    await db
      .update(schema.channels)
      .set({ name: moved("name") as never })
      .where(ne(schema.channels.id, ctx.channelId));
    await db.update(schema.agentGroups).set({ name: moved("name") as never });
    await db.update(schema.machines).set({ name: moved("name") as never });
    await db.update(schema.browserProfiles).set({ name: moved("name") as never });
    await db.update(schema.connectorConnections).set({ label: moved("label") as never });
    await db.update(schema.dbConnections).set({ label: moved("label") as never });
    await db.update(schema.mailAccounts).set({ label: moved("label") as never });
    await db.update(schema.providerCredentials).set({ label: moved("label") as never });
    await db.update(schema.integrationApps).set({ name: moved("name") as never });
    await db.update(schema.wikiPages).set({ title: moved("title") as never });
    await db.update(schema.artifacts).set({ title: moved("title") as never });
  },
});

const ROLLBACK = new Error("rollback");
/** Runs `body` in a transaction of `db` and takes back whatever it changed. */
export async function takenBack(db: Database, body: (tx: Database) => Promise<unknown>) {
  await db
    .transaction(async (tx) => {
      await body(tx as unknown as Database);
      throw ROLLBACK;
    })
    .catch((error: unknown) => {
      if (error !== ROLLBACK) throw error;
    });
}

/** Keeps the errors that aren't one of the app's own refusals: each would be a 500 the person reads as our fault. */
export function faultsOf() {
  const faults = new Map<string, string>();
  return {
    faults,
    /** One line per kind of fault, with an input that causes it. */
    said: () => [...faults].map(([fault, input]) => `${fault}\n  ${input}`),
    /** Whether `run` went through. `what`: the action and its input. */
    async goes(what: string, step: string, run: () => Promise<unknown>): Promise<boolean> {
      try {
        await run();
        return true;
      } catch (error) {
        if (!isExpectedError(error)) {
          const e = error as Error & { cause?: Error };
          const key = `${what.split(" ")[0]} · ${step} · ${(e.cause?.message ?? e.message).slice(0, 160)}`;
          if (!faults.has(key)) faults.set(key, what);
        }
        return false;
      }
    },
  };
}
