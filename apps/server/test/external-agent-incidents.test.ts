import { afterEach, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import { FORUM_RESOLVE_JOB } from "@agenteschat/engine";
import { authorize, LOOPBACK, mcp, pkce, registerClient, requestIdOf, token } from "./ai-apps";
import {
  type Browser,
  browser,
  createTestServer,
  joinByInvitation,
  ORIGIN,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

/** Incidents on T3 Code's existing `/mcp` (ADR 0368): real tool calls over made-up alerts. */

let t: TestServer;
afterEach(() => t?.close());

let rpc = 0;
async function call(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(t, bearer, {
    jsonrpc: "2.0",
    id: ++rpc,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const json = (await res.json()) as {
    error?: { message: string };
    // biome-ignore lint/suspicious/noExplicitAny: a tool's data, read loosely in tests
    result?: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };
  };
  const text = json.result?.content.map((c) => c.text).join("\n") ?? json.error?.message ?? "";
  return { isError: !json.result || json.result.isError === true, text, data: json.result?.structuredContent ?? {} };
}
const toolNames = async (bearer: string) => {
  const res = await mcp(t, bearer, { jsonrpc: "2.0", id: ++rpc, method: "tools/list" });
  return ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((x) => x.name);
};
const idOf = async (b: Browser) => ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;

const cpu = {
  title: "Sample CPU high",
  content: "CPU above 90%",
  severity: "critical",
  source: "monitor",
  status: "firing",
};

async function setup(scope: "workspace" | "personal" = "workspace") {
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: () => ({ chunks: ["A model answered."] }),
    resolveHost: async () => ["93.184.215.14"],
  });
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const { orgId, channelId: general } = await seedOrg(b);
  const org = `/api/app/organizations/${orgId}`;
  const owner = await idOf(b);
  const other = await joinByInvitation(t, b, orgId, "casey@example.com");
  const casey = await idOf(other);
  const channel = async (name: string) =>
    (
      (await (await b(`${org}/channels`, { json: { name, layout: "alerts", visibility: "private" } })).json()) as {
        id: string;
      }
    ).id;
  const channelId = await channel("sample-alerts");
  const elsewhere = await channel("other-alerts");
  await t.db.insert(schema.channelMembers).values({ orgId, channelId, userId: casey });
  const made = (await (
    await b(`${org}/external-agents`, { json: { name: "Helper", handle: "helper", scope } })
  ).json()) as { externalAgent: { agent: { id: string } }; token: string };
  const agentId = made.externalAgent.agent.id;
  if (scope === "workspace")
    await t.db
      .insert(schema.channelMembers)
      .values([general, channelId, elsewhere].map((id) => ({ orgId, channelId: id, agentId })))
      .onConflictDoNothing();
  const app = (await (
    await b(`${org}/integration-apps`, {
      json: {
        name: "Monitor",
        color: "teal",
        channels: [channelId, elsewhere].map((id) => ({ channelId: id, canPost: true })),
      },
    })
  ).json()) as { token: string };
  const signal = async (key: string, extra: Record<string, unknown> = {}, where = channelId) => {
    const res = await t.app.request(`/api/v1/channels/${where}/alerts/${key}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${app.token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...cpu, ...extra }),
    });
    expect(res.status).toBeLessThan(300);
    return ((await res.json()) as { alert_id: string }).alert_id;
  };
  await t.db.insert(schema.t3Bindings).values({
    orgId,
    agentId,
    owner,
    origin: "https://t3.example.com",
    projectId: "project",
    threadId: "target",
    allowedUsers: scope === "personal" ? [owner] : [owner, casey],
    allowedChannels: scope === "personal" ? [] : [general, channelId],
    state: "running",
    expires: new Date(Date.now() + 600_000),
    credential: { ciphertext: "fixture", wrappedDataKey: "fixture", kekId: "fixture" },
  });
  /** A person's mention, as the bridge's current turn. */
  const ask = async (who: Browser, threadId?: string, where = channelId, body = "@helper resolve this incident") => {
    const res = await who(`${org}/channels/${where}/messages`, { json: { body, ...(threadId ? { threadId } : {}) } });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await t.drain();
    const [wake] = await t.db
      .select()
      .from(schema.externalAgentWakes)
      .where(eq(schema.externalAgentWakes.messageId, id));
    if (!wake) throw new Error("No wake");
    await t.db
      .update(schema.t3Bindings)
      .set({ activeWake: wake.id, state: "running" })
      .where(eq(schema.t3Bindings.agentId, agentId));
    return { request_message_id: id };
  };
  const triage = (id: string, status: string) =>
    b(`${org}/channels/${channelId}/forum/posts/${id}`, { method: "PATCH", json: { status } });
  const board = async (id: string) => {
    const [row] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, id));
    return row?.meta as { forum: Record<string, unknown>; alert: Record<string, unknown> };
  };
  const audits = () =>
    t.db
      .select()
      .from(schema.auditLog)
      .where(
        and(eq(schema.auditLog.orgId, orgId), sql`${schema.auditLog.action} like 'external\\_agent.incident\\_%'`),
      );
  const as = (name: string, args: Record<string, unknown> = {}) => call(made.token, name, args);
  await as("get_identity");
  return {
    b,
    other,
    owner,
    casey,
    org,
    orgId,
    general,
    channelId,
    elsewhere,
    agentId,
    made,
    signal,
    ask,
    triage,
    board,
    audits,
    as,
  };
}

const fixed = "The deploy fixed it";

test("a person's request finds the incident from a reply, resolves it once on the board and reads it back", async () => {
  const x = await setup();
  const id = await x.signal("cpu");
  await x.signal("cpu", { content: "CPU 97%" });
  const second = await x.signal("disk", { title: "Sample disk full" });
  const ref = await x.ask(x.other, id);
  expect(await toolNames(x.made.token)).toEqual(
    expect.arrayContaining(["get_invocation_context", "list_incidents", "get_incident", "resolve_incident"]),
  );
  expect((await x.as("get_identity")).data.capabilities).toMatchObject({ incidents: true, resolve_incidents: true });

  // Two alerts in one channel: both listed, and the reply names its own thread's.
  const list = await x.as("list_incidents", ref);
  expect(list.isError, list.text).toBe(false);
  expect(list.data.incidents.map((i: { incident_id: string }) => i.incident_id)).toEqual([second, id]);
  const read = await x.as("get_incident", ref);
  expect(read.isError, read.text).toBe(false);
  expect(read.data.incident).toMatchObject({
    incident_id: id,
    status: "open",
    source_state: "firing",
    occurrences: 2,
    repeated: true,
    signal_after_request: false,
    last_signal: { untrusted_text: "CPU 97%" },
  });

  const thread = () => t.db.select().from(schema.messages).where(eq(schema.messages.threadId, id));
  const before = (await thread()).length;
  const input = { ...ref, message_id: id, signal_version: read.data.incident.signal_version, reason: fixed };
  // Sent twice at once, then again: one change, one audit entry.
  const twice = await Promise.all([x.as("resolve_incident", input), x.as("resolve_incident", input)]);
  expect(twice.map((r) => r.data.outcome).sort()).toEqual(["already_resolved", "resolved"]);
  expect(twice[0]?.data).toMatchObject({ verified: true, incident: { status: "resolved", source_state: "firing" } });
  expect((await x.as("resolve_incident", input)).data).toMatchObject({ outcome: "already_resolved", changed: false });

  expect((await x.as("get_incident", { ...ref, message_id: id })).data.incident.status).toBe("resolved");
  expect((await x.as("list_incidents", ref)).data.incidents).toHaveLength(1);
  expect((await x.as("list_incidents", { ...ref, status: "resolved" })).data.incidents[0].incident_id).toBe(id);
  expect((await x.board(second)).forum.status).toBe("open");
  // Both who asked, not the bridge's owner, and the agent that did it.
  const audits = await x.audits();
  expect(audits).toMatchObject([
    {
      action: "external_agent.incident_resolved",
      actorType: "agent",
      actorId: x.agentId,
      onBehalfOfUserId: x.casey,
      targetId: id,
      channelId: x.channelId,
      outcome: "done",
      details: { reason: fixed, requestMessageId: ref.request_message_id, previousStatus: "open", occurrences: 2 },
    },
  ]);
  expect(JSON.stringify(audits[0]?.details)).not.toContain("CPU");
  expect(await thread()).toHaveLength(before);
}, 30000);

test("a newer signal or a reopening, by the source or a person, refuses the version read before it", async () => {
  const x = await setup();
  const id = await x.signal("cpu");
  const ask = async () => ({ ...(await x.ask(x.b, id)), message_id: id });
  let ref = await ask();
  const version = async () => (await x.as("get_incident", ref)).data.incident.signal_version as string;
  const resolve = (signal_version: string) => x.as("resolve_incident", { ...ref, signal_version, reason: fixed });

  const first = await version();
  await x.signal("cpu", { content: "Again" });
  const stale = await resolve(first);
  expect(stale.isError).toBe(true);
  expect(stale.text).toContain("incident_changed");
  expect((await x.board(id)).forum.status).toBe("open");
  expect((await x.as("get_incident", ref)).data.incident.signal_after_request).toBe(true);
  expect((await resolve(await version())).text).toContain("incident_changed");
  expect(await x.audits()).toHaveLength(0);

  // Resolved, then the source fires again: the retry leaves the new occurrence open.
  ref = await ask();
  const second = await version();
  expect((await resolve(second)).data.outcome).toBe("resolved");
  await x.signal("cpu", { content: "Back" });
  expect((await resolve(second)).isError).toBe(true);
  expect((await x.board(id)).forum.status).toBe("open");

  // Resolved, then a person reopens it on the board, with no new signal: the retry leaves it open too.
  ref = await ask();
  const third = await version();
  expect((await resolve(third)).data.outcome).toBe("resolved");
  expect((await x.triage(id, "open")).status).toBe(200);
  expect((await resolve(third)).isError).toBe(true);
  expect((await x.as("get_incident", ref)).data.incident.reopened_after_request).toBe(true);
  expect((await resolve(await version())).text).toContain("incident_changed");
  expect((await x.board(id)).forum.status).toBe("open");
  expect(await x.audits()).toHaveLength(2);

  // Other triage leaves a new request valid.
  ref = await ask();
  const fourth = await version();
  await x.triage(id, "in_progress");
  expect((await resolve(fourth)).data.outcome).toBe("resolved");
}, 30000);

test("only this request, its author's rights and its conversation: anything else is refused", async () => {
  const x = await setup();
  const id = await x.signal("cpu");
  const hidden = await x.signal("secret", { title: "Hidden incident" }, x.elsewhere);
  const mine = await x.ask(x.b, id);
  const read = (await x.as("get_incident", mine)).data.incident;
  const valid = { message_id: id, signal_version: read.signal_version, reason: fixed };

  // Another conversation, an unknown one, a made-up request, a message that wakes nobody.
  for (const args of [{ message_id: hidden }, { message_id: crypto.randomUUID() }]) {
    const out = await x.as("get_incident", { ...mine, ...args });
    expect(out.isError).toBe(true);
    expect(out.text).not.toContain("Hidden");
    expect((await x.as("resolve_incident", { ...mine, ...valid, ...args })).isError).toBe(true);
  }
  expect((await x.as("list_incidents", { ...mine, conversation_id: x.elsewhere })).isError).toBe(true);
  for (const request_message_id of [crypto.randomUUID(), id])
    expect((await x.as("resolve_incident", { ...valid, request_message_id })).isError).toBe(true);
  expect((await x.as("get_incident", { message_id: id })).isError).toBe(true);
  // A credential or an address never reaches the audit log.
  for (const reason of ["Ask casey@example.com", "Rotated password=hunter2hunter2", "  "])
    expect((await x.as("resolve_incident", { ...mine, ...valid, reason })).isError).toBe(true);

  // Casey asks next: the owner's request is no longer this turn's, and its version is not Casey's.
  const theirs = await x.ask(x.other, id);
  expect((await x.as("resolve_incident", { ...mine, ...valid })).isError).toBe(true);
  expect((await x.as("resolve_incident", { ...theirs, ...valid })).text).toContain("incident_changed");
  const again = (await x.as("get_incident", theirs)).data.incident;
  const input = { ...theirs, message_id: id, signal_version: again.signal_version, reason: fixed };
  // Casey leaves the channel: the owner who is still in it lends them nothing.
  const cm = schema.channelMembers;
  await t.db.delete(cm).where(and(eq(cm.channelId, x.channelId), eq(cm.userId, x.casey)));
  expect((await x.as("get_incident", theirs)).isError).toBe(true);
  expect((await x.as("resolve_incident", input)).isError).toBe(true);

  // A request stopped by its author.
  const last = await x.ask(x.b, id);
  const version = (await x.as("get_incident", last)).data.incident.signal_version;
  await t.db
    .update(schema.externalAgentWakes)
    .set({ cancelledAt: new Date() })
    .where(eq(schema.externalAgentWakes.messageId, last.request_message_id));
  expect((await x.as("resolve_incident", { ...last, ...valid, signal_version: version })).isError).toBe(true);
  expect((await x.board(id)).forum.status).toBe("open");
  expect(await x.audits()).toHaveLength(0);
}, 30000);

test("an ordinary message is no incident, and another workspace's agent reaches none of this one's", async () => {
  const x = await setup();
  const id = await x.signal("cpu");
  const ref = await x.ask(x.b, undefined, x.general, "@helper hello");
  const plain = await x.as("get_incident", ref);
  expect(plain.isError).toBe(true);
  expect(plain.text).toContain("not_incident");
  expect((await x.as("list_incidents", ref)).data).toMatchObject({ alerts_channel: false, incidents: [] });
  // The alerts channel isn't the conversation that asked.
  expect((await x.as("get_incident", { ...ref, message_id: id })).isError).toBe(true);

  const inside = await x.ask(x.b, id);
  const signal_version = (await x.as("get_incident", inside)).data.incident.signal_version;
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  const created = (await (await stranger("/api/app/organizations", { json: { name: "Beta" } })).json()) as {
    organization: { id: string };
  };
  const foreign = (await (
    await stranger(`/api/app/organizations/${created.organization.id}/external-agents/t3`, {
      json: { name: "Foreign", handle: "foreign", issueToken: true },
    })
  ).json()) as { token: string };
  expect((await call(foreign.token, "get_identity")).isError).toBe(false);
  const args = { ...inside, message_id: id };
  expect((await call(foreign.token, "get_incident", args)).isError).toBe(true);
  expect((await call(foreign.token, "resolve_incident", { ...args, signal_version, reason: fixed })).isError).toBe(
    true,
  );
  expect((await x.board(id)).forum.status).toBe("open");
}, 30000);

async function connectAsAgent(x: Awaited<ReturnType<typeof setup>>, access: "read" | "manage") {
  const reg = await registerClient(t, { client_name: "Reader", redirect_uris: [LOOPBACK] });
  const client_id = ((await reg.json()) as { client_id: string }).client_id;
  const { verifier, challenge } = pkce();
  const { location } = await authorize(t, {
    client_id,
    redirect_uri: LOOPBACK,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s",
    resource: `${ORIGIN}/mcp`,
  });
  const decided = await x.b(`/api/app/authorize/${requestIdOf(location)}/agent`, {
    json: { orgId: x.orgId, access, agentId: x.agentId },
  });
  const code = new URL(((await decided.json()) as { redirectTo: string }).redirectTo).searchParams.get("code") ?? "";
  const { json } = await token(t, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    client_id,
    redirect_uri: LOOPBACK,
  });
  return String(json.access_token);
}

test("a read-only connection reads incidents and can't resolve them", async () => {
  const x = await setup();
  const id = await x.signal("cpu");
  const ref = await x.ask(x.b, id);
  const bearer = await connectAsAgent(x, "read");
  // Not matched yet with the bridge: it reads nothing.
  expect((await call(bearer, "get_incident", ref)).isError).toBe(true);
  const { connection_code } = (await call(bearer, "get_identity")).data;
  await x.b(`${x.org}/external-agents/${x.agentId}/t3`, { json: { action: "reverse_oauth", code: connection_code } });
  expect((await call(bearer, "get_identity")).data.capabilities).toMatchObject({
    incidents: true,
    resolve_incidents: false,
  });
  const read = await call(bearer, "get_incident", ref);
  expect(read.isError, read.text).toBe(false);
  expect(await toolNames(bearer)).not.toContain("resolve_incident");
  const { signal_version } = read.data.incident;
  expect(
    (await call(bearer, "resolve_incident", { ...ref, message_id: id, signal_version, reason: fixed })).isError,
  ).toBe(true);
  expect((await x.board(id)).forum.status).toBe("open");
}, 30000);

test("a personal agent works on its owner's request after the bridge answered, within its conversation access", async () => {
  const x = await setup("personal");
  const reach = (mode: string) =>
    t.db
      .update(schema.agents)
      .set({ reach: { channels: { mode }, dms: { mode: "mentioned" } } as never })
      .where(eq(schema.agents.id, x.agentId));
  await reach("current_thread");
  const id = await x.signal("cpu");
  const second = await x.signal("disk");
  const ref = await x.ask(x.b, id);
  const read = await x.as("get_incident", ref);
  expect(read.isError, read.text).toBe(false);
  // Its thread only: the channel's other alert is neither listed nor read.
  expect((await x.as("list_incidents", ref)).data.incidents).toHaveLength(1);
  expect((await x.as("get_incident", { ...ref, message_id: second })).isError).toBe(true);
  // The bridge's turn is over.
  await t.db
    .update(schema.t3Bindings)
    .set({ activeWake: null, state: "ready" })
    .where(eq(schema.t3Bindings.agentId, x.agentId));
  const input = { ...ref, message_id: id, signal_version: read.data.incident.signal_version, reason: fixed };
  await reach("mention_only");
  expect((await x.as("resolve_incident", input)).isError).toBe(true);
  await reach("current_thread");
  const done = await x.as("resolve_incident", input);
  expect(done.data, done.text).toMatchObject({ outcome: "resolved", verified: true });
  expect(await x.audits()).toMatchObject([{ actorId: x.agentId, onBehalfOfUserId: x.owner }]);
}, 30000);

test("an incident its app must confirm stays unresolved, and is asked of the app once", async () => {
  const x = await setup();
  const id = await x.signal("cpu");
  await t.db
    .update(schema.messages)
    .set({ meta: sql`jsonb_set(${schema.messages.meta}, '{forum,externalId}', '"case-1"'::jsonb)` })
    .where(eq(schema.messages.id, id));
  const ref = { ...(await x.ask(x.b, id)), message_id: id };
  const { signal_version } = (await x.as("get_incident", ref)).data.incident;
  const input = { ...ref, signal_version, reason: fixed };
  // No connected webhook: nobody could confirm it.
  expect((await x.as("resolve_incident", input)).isError).toBe(true);
  await t.db
    .update(schema.integrationApps)
    .set({
      webhookUrl: "https://hooks.example.com/incidents",
      webhookSecretCiphertext: "fixture",
    })
    .where(eq(schema.integrationApps.orgId, x.orgId));
  const pending = {
    outcome: "pending_app",
    verified: false,
    incident: { status: "open", resolution_pending: true },
  };
  const asked = await x.as("resolve_incident", input);
  expect(asked.data, asked.text).toMatchObject({ ...pending, changed: true });
  expect((await x.as("resolve_incident", input)).data).toMatchObject({ ...pending, changed: false });
  const jobs = await t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, FORUM_RESOLVE_JOB));
  expect(jobs).toHaveLength(1);
  expect(jobs[0]?.payload).toMatchObject({ postId: id, actorId: x.owner });
  expect(await x.audits()).toMatchObject([{ action: "external_agent.incident_requested", outcome: "pending" }]);
}, 30000);

// The incident fixture supplies an authenticated bridge, two people, and both allowed and denied channels.
for (const scope of ["personal", "workspace"] as const) {
  test(`${scope} T3 uses the same MCP to ask an allowed agent without accepting caller-supplied identity`, async () => {
    const x = await setup(scope);
    const url = `${x.org}/external-agents/${x.agentId}/consultations`;
    expect([403, 404]).toContain((await x.other(url)).status);
    const initial = await x.b(url);
    expect(initial.status).toBe(200);
    const config = (await initial.json()) as { peers: { id: string; handle: string }[]; revision: string | null };
    const agent = config.peers.find((p) => p.handle === "dev");
    if (!agent) throw new Error("No available workspace agent");
    expect(config).toMatchObject({ canAsk: [], canBeAskedBy: [], revision: null });
    expect(config.peers.some((p) => p.id === x.agentId)).toBe(false);
    const json = { revision: config.revision, canAsk: [agent.id], canBeAskedBy: [] };
    expect([403, 404]).toContain((await x.other(url, { method: "PUT", json })).status);
    expect((await x.b(url, { method: "PUT", json: { ...json, canAsk: [x.agentId] } })).status).toBe(400);
    expect(await toolNames(x.made.token)).not.toContain("ask_agent");
    const saved = await x.b(url, { method: "PUT", json });
    expect(saved.status).toBe(200);
    const { revision } = (await saved.json()) as { revision: string };
    expect((await x.b(url, { method: "PUT", json })).status).toBe(409);
    const tools = await toolNames(x.made.token);
    for (const name of ["list_agent_contacts", "ask_agent", "get_agent_reply"]) expect(tools).toContain(name);
    const original = await x.ask(x.b, undefined, x.general, "@helper check with dev");
    const list = await x.as("list_agent_contacts", original);
    expect(list.data.contacts).toContainEqual({ name: "Dev", handle: "dev" });
    const ask = { ...original, agent: "dev", question: "Is staging ready?", idempotency_key: "ask-once" };
    expect((await x.as("ask_agent", { ...ask, user_id: x.casey })).isError).toBe(true);
    expect((await x.as("ask_agent", { ...ask, agent: "helper" })).isError).toBe(true);
    const sent = await x.as("ask_agent", ask);
    expect(sent.data).toMatchObject({ duplicate: false });
    const again = await x.as("ask_agent", ask);
    expect(again.data).toEqual({ ...sent.data, duplicate: true });
    const check = { ...original, consultation_id: sent.data.consultation_id };
    await t.drain();
    expect((await x.as("get_agent_reply", check)).data).toMatchObject({
      status: "answered",
      untrusted_answer: "A model answered.",
    });
    const other = await x.ask(x.b, undefined, x.general, "@helper another request");
    expect((await x.as("get_agent_reply", { ...check, ...other })).isError).toBe(true);
    expect((await x.b(url, { method: "PUT", json: { revision, canAsk: [], canBeAskedBy: [agent.id] } })).status).toBe(
      200,
    );
    expect(await toolNames(x.made.token)).not.toContain("ask_agent");
    expect((await x.as("ask_agent", { ...ask, ...other })).isError).toBe(true);
  }, 30000);
}

test("a personal bridge must verify its chosen OAuth connection to consult and loses pending work on unlink", async () => {
  const x = await setup("personal");
  const url = `${x.org}/external-agents/${x.agentId}`;
  const conf = (await (await x.b(`${url}/consultations`)).json()) as { peers: { id: string; handle: string }[] };
  const peer = conf.peers.find((p) => p.handle === "dev");
  if (!peer) throw new Error("Expected a workspace peer");
  expect(
    (
      await x.b(`${url}/consultations`, {
        method: "PUT",
        json: { revision: null, canAsk: [peer.id], canBeAskedBy: [] },
      })
    ).status,
  ).toBe(200);
  const bearer = await connectAsAgent(x, "manage");
  const ask = async (key: string) => {
    const original = await x.ask(x.b, undefined, x.general, "@helper ask dev");
    return { ...original, agent: "dev", question: "What is the version?", idempotency_key: key };
  };
  const old = await ask("first");
  expect((await call(bearer, "ask_agent", old)).isError).toBe(true);
  const { connection_code } = (await call(bearer, "get_identity")).data;
  const select = (code: string | null) => x.b(`${url}/t3`, { json: { action: "reverse_oauth", code } });
  expect((await select(connection_code)).status).toBe(200);
  expect((await call(bearer, "get_identity")).data.capabilities).toMatchObject({ agent_consultations: true });
  const q = await ask("second");
  const sent = await call(bearer, "ask_agent", q);
  expect(sent.data, sent.text).toMatchObject({ duplicate: false });
  await t.drain();
  const ref = { request_message_id: q.request_message_id, consultation_id: sent.data.consultation_id };
  expect((await call(bearer, "get_agent_reply", ref)).data).toMatchObject({
    status: "answered",
    untrusted_answer: "A model answered.",
  });
  const queued = await ask("third");
  const pending = await call(bearer, "ask_agent", queued);
  expect(pending.data, pending.text).toMatchObject({ duplicate: false });
  expect((await select(null)).status).toBe(200);
  await t.drain();
  expect(
    (
      await call(bearer, "get_agent_reply", {
        request_message_id: queued.request_message_id,
        consultation_id: pending.data.consultation_id,
      })
    ).isError,
  ).toBe(true);
  const [row] = await t.db
    .select()
    .from(schema.agentConsultations)
    .where(eq(schema.agentConsultations.id, pending.data.consultation_id));
  expect(row?.status).not.toBe("answered");
}, 30000);
