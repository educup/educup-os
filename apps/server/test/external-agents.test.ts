import { afterEach, describe, expect, test } from "bun:test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { channelTopic } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  createFileArtifact,
  EXTERNAL_WORKING_JOB,
  EXTERNAL_WORKING_MS,
  expireExternalApproval,
  expireExternalWorking,
  getMessage,
  insertMessage,
  receiptsFor,
} from "@agenteschat/engine";
import { authorize, mcp, pkce, registerClient, requestIdOf, token } from "./ai-apps";
import { browser, createTestServer, joinByInvitation, ORIGIN, seedOrg, signUp, type TestServer } from "./harness";

/** External agents (ADR 0281): made in Settings, woken by mentions, DMs and thread replies, working through `/mcp`. */

interface Hit {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** A fake outside world: every POST recorded; a verification echoed unless told otherwise. */
function fakeOutside() {
  const hits: Hit[] = [];
  const state = { echo: true, status: 200 };
  const fetchFake = Object.assign(
    async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const body = String(init.body ?? "");
      hits.push({ url, headers, body });
      const parsed = JSON.parse(body) as { type?: string; challenge?: string };
      if (parsed.type === "verification")
        return Response.json(state.echo ? { challenge: parsed.challenge } : { ok: true }, { status: 200 });
      return new Response("ok", { status: state.status });
    },
    { preconnect: () => {} },
  ) as typeof globalThis.fetch;
  return { fetch: fetchFake, hits, state };
}

let t: TestServer;
let outside: ReturnType<typeof fakeOutside>;
afterEach(() => t?.close());

async function start() {
  outside = fakeOutside();
  t = await createTestServer({
    reply: () => ({ chunks: ["A model answered."] }),
    resolveHost: async () => ["93.184.215.14"],
    externalFetch: outside.fetch,
  });
}

type Made = {
  externalAgent: { agent: { id: string; handle: string; external?: boolean }; tokenHint: string | null };
  token: string;
};

async function setup(webhook?: { webhookUrl: string; webhookKey: string }) {
  await start();
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const seeded = await seedOrg(b);
  const res = await b(`/api/app/organizations/${seeded.orgId}/external-agents`, {
    json: { name: "Grok", handle: "grok", ...webhook },
  });
  expect(res.status).toBe(201);
  const made = (await res.json()) as Made;
  const agentId = made.externalAgent.agent.id;
  await b(`/api/app/organizations/${seeded.orgId}/channels/${seeded.channelId}/members`, { json: { agentId } });
  const post = async (body: string, threadId?: string) => {
    const r = await b(`/api/app/organizations/${seeded.orgId}/channels/${seeded.channelId}/messages`, {
      json: { body, ...(threadId ? { threadId } : {}) },
    });
    expect(r.status).toBe(201);
    return (await r.json()) as { id: string; createdAt: string };
  };
  return { b, ...seeded, devId: seeded.agentId, made, agentId, post };
}

async function connectAs(b: ReturnType<typeof browser>, orgId: string, agentId: string) {
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const reg = await registerClient(t, { client_name: "ChatGPT", redirect_uris: [redirectUri] });
  const clientId = ((await reg.json()) as { client_id: string }).client_id;
  const { verifier, challenge } = pkce();
  const { location } = await authorize(t, {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s",
    resource: `${ORIGIN}/mcp`,
  });
  const req = requestIdOf(location);
  const view = (await (await b(`/api/app/authorize/${req}`)).json()) as {
    workspaces: { id: string; externalAgents?: { id: string }[] }[];
  };
  // Its own route: a server that predates external agents has none, so it can never connect the person instead.
  const decided = await b(`/api/app/authorize/${req}/agent`, { json: { orgId, access: "manage", agentId } });
  return { view, decided, clientId, verifier, redirectUri, req };
}

let rpc = 0;
async function call(bearer: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(t, bearer, {
    jsonrpc: "2.0",
    id: ++rpc,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const json = (await res.json()) as {
    // biome-ignore lint/suspicious/noExplicitAny: a tool's data, read loosely in tests
    result?: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };
  };
  if (!json.result) throw new Error(`${name}: ${res.status} ${JSON.stringify(json)}`);
  const text = json.result.content.map((c) => c.text).join("\n");
  return { isError: json.result.isError === true, text, data: json.result.structuredContent ?? {} };
}

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "openai-mcp", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

/** A 2026 request as ChatGPT sends it: the protocol header, no `Mcp-Name`. */
async function modern(bearer: string, method: string, params: Record<string, unknown> = {}) {
  const res = await mcp(
    t,
    bearer,
    { jsonrpc: "2.0", id: ++rpc, method, params: { ...params, _meta: META } },
    { "mcp-protocol-version": "2026-07-28", "mcp-method": method, "user-agent": "openai-mcp/1.0.0" },
  );
  return (await res.json()) as {
    result?: Record<string, unknown>;
    error?: { code: number; data?: { reason?: string } };
  };
}

const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;
const HOOK = "https://hooks.example.com/webhook/mcp-events/abc";

const verifies = (hit: Hit, secret: string) => {
  const key = Buffer.from(secret.slice(6), "base64");
  const expected = createHmac("sha256", key)
    .update(`${hit.headers["webhook-id"]}.${hit.headers["webhook-timestamp"]}.${hit.body}`)
    .digest("base64");
  return (hit.headers["webhook-signature"] ?? "").split(" ").includes(`v1,${expected}`);
};

describe("Settings › External agents", () => {
  test("the saved integration supplies the avatar in both scopes, independent of name and overridden by photos", async () => {
    const { b, orgId, agentId } = await setup();
    const base = `/api/app/organizations/${orgId}`;
    const create = async (path: string, json: object) => {
      const res = await b(`${base}/external-agents${path}`, { json });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { externalAgent?: Made["externalAgent"]; agent: { id: string } };
      return (body.externalAgent ?? body).agent.id;
    };
    const t3 = await create("/t3", { scope: "personal", name: "Explorer", handle: "explorer" });
    const dot = await create("", { scope: "workspace", name: "Helper", handle: "helper", template: "chatgpt" });
    const grok = await create("", {
      name: "Builder",
      handle: "builder",
      template: "grok",
      webhookUrl: HOOK,
      webhookKey: "example-key",
    });
    const directory = async () => {
      const data = (await (await b(`${base}/agents`)).json()) as {
        agents: {
          id: string;
          externalDelivery?: { provider: string; status: string };
          appearance?: { mark?: string; image?: string };
        }[];
      };
      expect(data.agents.find((a) => a.id === t3)?.externalDelivery).toEqual({ provider: "T3 Code", status: "setup" });
      return new Map(data.agents.map((a) => [a.id, a.appearance]));
    };
    const looks = await directory();
    expect(looks.get(agentId)?.mark).toBeUndefined();
    expect(looks.get(dot)?.mark).toBe("chatgpt-dots");
    expect(looks.get(t3)?.mark).toBe("t3");
    expect(looks.get(grok)?.mark).toBe("grok-bot");
    const image = `/api/app/agent-images/${orgId}/${dot}/0123456789abcdef.webp`;
    await t.db
      .update(schema.agents)
      .set({ appearance: { color: "rose", eyes: "dots", accessory: "none", image } })
      .where(eq(schema.agents.id, dot));
    expect((await directory()).get(dot)?.image).toBe(image);
    expect((await directory()).get(dot)?.mark).toBeUndefined();
    await t.db.update(schema.agents).set({ appearance: null }).where(eq(schema.agents.id, dot));
    expect((await directory()).get(dot)?.mark).toBe("chatgpt-dots");
  });
  test("an admin makes one: an agent like any other, its token shown once", async () => {
    const { b, orgId, made, agentId } = await setup();
    expect(made.token).toMatch(/^agx_/);
    expect(made.externalAgent.agent.external).toBe(true);
    const list = await (await b(`/api/app/organizations/${orgId}/external-agents`)).json();
    expect(JSON.stringify(list)).not.toContain(made.token);
    expect(list).toMatchObject({ mcpUrl: `${ORIGIN}/mcp`, externalAgents: [{ agent: { id: agentId } }] });
    const agents = (await (await b(`/api/app/organizations/${orgId}/agents`)).json()) as {
      agents: { id: string; external?: boolean }[];
    };
    expect(agents.agents.find((a) => a.id === agentId)?.external).toBe(true);
    expect(agents.agents.find((a) => a.id === agentId)).toMatchObject({
      externalDelivery: { provider: "MCP", status: "configured" },
    });
  });

  test("a member who doesn't manage agents can't make or see one", async () => {
    const { b, orgId } = await setup();
    const other = await joinByInvitation(t, b, orgId, "bia@example.com");
    const made = await other(`/api/app/organizations/${orgId}/external-agents`, {
      json: { name: "X", handle: "xbot" },
    });
    expect(made.status).toBe(403);
    const list = (await (await other(`/api/app/organizations/${orgId}/external-agents`)).json()) as {
      externalAgents: unknown[];
    };
    expect(list.externalAgents).toEqual([]);
  });

  test("the webhook key is stored sealed and never shown; a webhook without a key is refused", async () => {
    const { b, orgId, agentId } = await setup();
    const bare = await b(`/api/app/organizations/${orgId}/external-agents/${agentId}/webhook`, {
      method: "PUT",
      json: { webhookUrl: "https://bot.example.com/routines/1" },
    });
    expect(bare.status).toBe(400);
    const res = await b(`/api/app/organizations/${orgId}/external-agents/${agentId}/webhook`, {
      method: "PUT",
      json: { webhookUrl: "https://bot.example.com/routines/1", webhookKey: "Bearer key-that-is-secret-1234" },
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("key-that-is-secret");
    expect(JSON.parse(text).webhook).toMatchObject({ url: "https://bot.example.com/routines/1", keyHint: "1234" });
    const [row] = await t.db.select().from(schema.externalAgents).where(eq(schema.externalAgents.agentId, agentId));
    expect(row?.webhookKeyCiphertext).not.toContain("key-that-is-secret");
  });

  test("revoking its token stops it at once", async () => {
    const { b, orgId, agentId, made } = await setup();
    expect((await call(made.token, "get_identity")).isError).toBe(false);
    await b(`/api/app/organizations/${orgId}/external-agents/${agentId}/token`, { method: "DELETE" });
    const res = await mcp(t, made.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
  });
});

describe("wakes", () => {
  test("a mention hands off at once: no model runs, the wake goes to its webhook with the bearer key", async () => {
    const { post, agentId, orgId } = await setup({
      webhookUrl: "https://bot.example.com/routines/1",
      webhookKey: "grok-key-0001",
    });
    const asked = await post("@grok what ships today?");
    await t.drain();
    const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));
    expect(run?.status).toBe("done");
    expect(run?.turns).toBe(0);
    const replies = await t.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, agentId));
    expect(replies).toHaveLength(0);
    const [wake] = await t.db
      .select()
      .from(schema.externalAgentWakes)
      .where(eq(schema.externalAgentWakes.agentId, agentId));
    expect(wake).toMatchObject({ messageId: asked.id, reason: "mention", orgId });
    const hit = outside.hits.find((h) => h.url === "https://bot.example.com/routines/1");
    expect(hit?.headers.authorization).toBe("Bearer grok-key-0001");
    const body = JSON.parse(hit?.body ?? "{}");
    expect(body).toMatchObject({
      type: "agent.wake",
      agent: { id: agentId, handle: "grok" },
      wake: { message_id: asked.id, reason: "mention", untrusted_snippet: "@grok what ships today?" },
      mcp_url: `${ORIGIN}/mcp`,
    });
  });

  test("a message nobody mentions is never routed to it", async () => {
    const { post, agentId } = await setup();
    await post("good morning everyone");
    await t.drain();
    const wakes = await t.db
      .select()
      .from(schema.externalAgentWakes)
      .where(eq(schema.externalAgentWakes.agentId, agentId));
    expect(wakes).toHaveLength(0);
  });

  test("a DM wakes it; a person's reply in a thread it answered in wakes it again", async () => {
    const { b, orgId, agentId, made, post } = await setup();
    const dm = (await (await b(`/api/app/organizations/${orgId}/dms`, { json: { agentId } })).json()) as {
      channelId: string;
    };
    const hi = (await (
      await b(`/api/app/organizations/${orgId}/channels/${dm.channelId}/messages`, { json: { body: "hi there" } })
    ).json()) as { id: string };
    const asked = await post("@grok can you check the build?");
    await t.drain();
    const answered = await call(made.token, "reply_to_message", { message_id: asked.id, text: "Looking now." });
    expect(answered.isError).toBe(false);
    const thanks = await post("thanks, and the tests?", asked.id);
    await t.drain();
    const wakes = await t.db
      .select({ messageId: schema.externalAgentWakes.messageId, reason: schema.externalAgentWakes.reason })
      .from(schema.externalAgentWakes)
      .where(eq(schema.externalAgentWakes.agentId, agentId));
    // Each by its message: the DM and the channel are handed off by separate runs, in no set order.
    const reasonOf = new Map(wakes.map((w) => [w.messageId, w.reason]));
    expect(wakes).toHaveLength(3);
    expect(reasonOf.get(hi.id)).toBe("dm");
    expect(reasonOf.get(asked.id)).toBe("mention");
    expect(reasonOf.get(thanks.id)).toBe("thread");
  });
});

describe("/mcp as the agent", () => {
  test("T3 delegates read a prior file and report in the right thread while another turn runs", async () => {
    const { b, orgId, channelId, post } = await setup();
    const owner = ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
    const made = (await (
      await b(`/api/app/organizations/${orgId}/external-agents`, {
        json: { name: "Reader", handle: "reader", scope: "personal" },
      })
    ).json()) as Made;
    const agentId = made.externalAgent.agent.id;
    await t.db
      .update(schema.agents)
      .set({ reach: { channels: { mode: "current_thread" }, dms: { mode: "mentioned" } } })
      .where(eq(schema.agents.id, agentId));
    const file = await createFileArtifact(t.engine.artifacts, { type: "person", userId: owner }, orgId, {
      channelId,
      title: "sample.csv",
      name: "sample.csv",
      bytes: new TextEncoder().encode("a,b\n1,2\n"),
      contentType: "text/csv",
    });
    const root = (await (
      await b(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
        json: { body: "Source", attachments: [file.id] },
      })
    ).json()) as { id: string };
    const ask = await post("@reader read this", root.id);
    const other = await post("@reader different task");
    await t.drain();
    const w = schema.externalAgentWakes;
    const [first] = await t.db.select().from(w).where(eq(w.messageId, ask.id));
    const [second] = await t.db.select().from(w).where(eq(w.messageId, other.id));
    if (!first || !second) throw new Error("Missing requests");
    await t.db.insert(schema.t3Bindings).values({
      orgId,
      agentId,
      owner,
      origin: "https://t3.example.com",
      projectId: "project",
      threadId: "target",
      allowedUsers: [owner],
      state: "running",
      activeWake: first.id,
      expires: new Date(Date.now() + 60000),
      credential: { ciphertext: "fixture", wrappedDataKey: "fixture", kekId: "fixture" },
    });
    const invoke = (name: string, args: Record<string, unknown> = {}) => call(made.token, name, args);
    expect((await invoke("get_identity")).data.capabilities.follow_up_replies).toBe(true);
    const ref = { request_message_id: ask.id };
    expect((await invoke("get_invocation_context", ref)).data.message.id).toBe(ask.id);
    await t.db.update(schema.t3Bindings).set({ activeWake: second.id }).where(eq(schema.t3Bindings.agentId, agentId));
    expect((await invoke("read_thread", { ...ref, message_id: ask.id })).data.thread_root.id).toBe(root.id);
    expect((await invoke("get_message", { ...ref, message_id: other.id })).isError).toBe(true);
    const download = { ...ref, message_id: root.id, attachment_id: file.id, version: 1 };
    expect((await invoke("download_attachment", download)).data.next_offset).toBeNull();
    // The whole file in one GET (ADR 0281, addendum 2026-12-19): checked again as the agent and audited.
    const linked = await invoke("get_attachment_link", download);
    expect(linked.isError, linked.text).toBe(false);
    expect(Date.parse(linked.data.expires_at) - Date.now()).toBeLessThanOrEqual(600_000);
    const path = new URL(linked.data.download_url).pathname;
    expect(path.startsWith("/api/external-agent-files/")).toBe(true);
    const got1 = await t.app.request(path);
    expect(got1.status).toBe(200);
    expect(await got1.text()).toBe("a,b\n1,2\n");
    expect(got1.headers.get("content-disposition")).toContain("sample.csv");
    expect(got1.headers.get("cache-control")).toBe("private, no-store");
    const ranged = await t.app.request(path, { headers: { range: "bytes=0-2" } });
    expect(await ranged.text()).toBe("a,b");
    const audited = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "external_agent.attachment_downloaded"));
    expect(audited).toHaveLength(2);
    expect(audited[0]).toMatchObject({ actorType: "agent", actorId: agentId, targetId: file.id });
    const [payload, signature] = path.slice("/api/external-agent-files/".length).split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(payload ?? "", "base64url").toString()), version: 2 }),
    ).toString("base64url");
    expect((await t.app.request(`/api/external-agent-files/${forged}.${signature}`)).status).toBe(404);
    expect((await invoke("get_attachment_link", { ...download, version: 2 })).isError).toBe(true);
    const report = {
      message_id: ask.id,
      text: "Report",
      idempotency_key: "final",
      questionnaire: { title: "Feedback", questions: [{ question: "Any comments?", options: [] }] },
    };
    const got = await invoke("reply_to_message", report);
    expect(got.isError, got.text).toBe(false);
    expect(got.data.message.thread_root_id).toBe(root.id);
    expect((await invoke("reply_to_message", report)).data.duplicate).toBe(true);
    const cards = await t.db.select().from(schema.artifacts).where(eq(schema.artifacts.kind, "choices"));
    expect(cards).toMatchObject([{ threadId: root.id, createdById: agentId }]);
    const reply = await b(`/api/app/organizations/${orgId}/choices/${cards[0]?.id}/answer`, {
      json: { picks: [0], selections: [[]], others: ["Continue tomorrow"] },
    });
    expect(reply.status).toBe(200);
    const { messageId } = (await reply.json()) as { messageId: string };
    await t.drain();
    const [answered] = await t.db.select().from(w).where(eq(w.messageId, messageId));
    expect(answered?.agentId).toBe(agentId);
    await t.db.update(schema.artifacts).set({ agentBase: "none" }).where(eq(schema.artifacts.id, file.id));
    expect((await invoke("download_attachment", download)).isError).toBe(true);
    expect((await t.app.request(path)).status).toBe(404);
    expect((await invoke("reply_to_message", { ...report, idempotency_key: "late" })).isError).toBe(true);
  }, 30000);
  test("personal context follows the invoked thread and only its own mention's attachment when narrowed", async () => {
    const { b, orgId, channelId, post, devId } = await setup();
    // Keep the two pagination fixtures adjacent. The seeded Dev can otherwise reply during drain().
    const removed = await b(`/api/app/organizations/${orgId}/channels/${channelId}/members/agents/${devId}`, {
      method: "DELETE",
    });
    expect(removed.ok).toBe(true);
    const made = (await (
      await b(`/api/app/organizations/${orgId}/external-agents`, {
        json: { name: "Reader", handle: "reader", scope: "personal" },
      })
    ).json()) as Made;
    const id = made.externalAgent.agent.id;
    const userId = ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
    const setMode = async (mode: "current_thread" | "mention_only") =>
      t.db
        .update(schema.agents)
        .set({ reach: { channels: { mode }, dms: { mode: "mentioned" } } })
        .where(eq(schema.agents.id, id));
    await setMode("current_thread");
    const outside = await post("outside");
    const root = await post("Root question");
    const first = await post("Additional context", root.id);
    const file = await createFileArtifact(t.engine.artifacts, { type: "person", userId }, orgId, {
      channelId,
      title: "only.csv",
      name: "only.csv",
      bytes: new TextEncoder().encode("a,b\n1,2\n"),
    });
    const request = await b(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
      json: { body: "@reader read the CSV", threadId: root.id, attachments: [file.id] },
    });
    expect(request.status).toBe(201);
    const message_id = ((await request.json()) as { id: string }).id;
    await t.drain();
    const wake_id = (await call(made.token, "read_inbox")).data.wakes[0].wake_id;
    const query = (name: string, args: Record<string, unknown> = {}) => call(made.token, name, { wake_id, ...args });
    const thread = await query("read_thread", { message_id: root.id, limit: 1 });
    expect(thread.data.thread_root.id).toBe(root.id);
    expect(thread.data.replies[0].id).toBe(message_id);
    const page = await query("read_thread", { message_id: root.id, before: thread.data.next_before });
    expect(page.data.replies[0].id).toBe(first.id);
    expect((await query("get_message", { message_id: outside.id })).isError).toBe(true);
    expect((await query("get_message", { message_id: first.id, wake_id: message_id })).isError).toBe(true);
    await setMode("mention_only");
    expect((await query("get_message", { message_id: root.id })).isError).toBe(true);
    const single = await query("read_thread", { message_id });
    expect(single.data.thread_root).toBeNull();
    expect(single.data.message.id).toBe(message_id);
    expect((await query("list_attachments")).data.attachments).toHaveLength(1);
    const ref = { message_id, attachment_id: file.id, version: 1 };
    expect((await query("download_attachment", ref)).data.next_offset).toBeNull();
    await t.db.update(schema.artifacts).set({ agentBase: "none" }).where(eq(schema.artifacts.id, file.id));
    expect((await query("get_attachment", ref)).isError).toBe(true);
    expect((await query("download_attachment", ref)).isError).toBe(true);
  }, 30000);
  test.each([false, true])(
    "context reads four older CSVs by another person, paginates, and stops on revocation (T3 OAuth %s)",
    async (t3) => {
      const { made, orgId, channelId, b, post, agentId } = await setup();
      const other = await joinByInvitation(t, b, orgId, "csv@example.com");
      const userId = ((await (await other("/api/app/me")).json()) as { user: { id: string } }).user.id;
      const ids: string[] = [];
      const bytes = new TextEncoder().encode(`id,count\n${"1,2\n".repeat(40000)}`);
      for (let i = 0; i < 4; i++) {
        const name = `part-${i}.csv`;
        const file = await createFileArtifact(t.engine.artifacts, { type: "person", userId }, orgId, {
          channelId,
          title: name,
          name,
          bytes,
          contentType: "text/csv",
        });
        ids.push(file.id);
        const res = await other(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
          json: { body: `Sample totals ${i}`, attachments: [file.id] },
        });
        expect(res.status).toBe(201);
      }
      const asked = await post("@grok total the previous four CSV files");
      await t.drain();
      const wake_id = (await call(made.token, "read_inbox")).data.wakes[0].wake_id;
      let bearer = made.token;
      if (t3) {
        const owner = ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
        await t.db.insert(schema.t3Bindings).values({
          orgId,
          agentId,
          owner,
          origin: "https://t3.example.com",
          projectId: "project",
          threadId: "target",
          allowedUsers: [owner],
          allowedChannels: [channelId],
          state: "running",
          activeWake: wake_id,
          expires: new Date(Date.now() + 60000),
          credential: { ciphertext: "fixture", wrappedDataKey: "fixture", kekId: "fixture" },
        });
        const { decided, clientId, verifier, redirectUri } = await connectAs(b, orgId, agentId);
        const code =
          new URL(((await decided.json()) as { redirectTo: string }).redirectTo).searchParams.get("code") ?? "";
        const { json } = await token(t, {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: clientId,
          redirect_uri: redirectUri,
        });
        bearer = String(json.access_token);
        const initial = await call(bearer, "get_identity");
        expect(initial.data).toMatchObject({
          authentication: "oauth",
          agent_token_verified: false,
          capabilities: { invocation_context: false },
        });
        expect((await call(bearer, "get_invocation_context", { wake_id })).isError).toBe(true);
        const settings = (input: object) =>
          b(`/api/app/organizations/${orgId}/external-agents/${agentId}/t3`, { json: input });
        const selected = initial.data.connection_code;
        expect(selected).toBeString();
        expect(await (await settings({ action: "status" })).json()).toMatchObject({
          oauthChoices: [{ value: selected }],
        });
        expect((await settings({ action: "reverse_oauth", code: selected })).status).toBe(200);
      }
      const query = (name: string, args: Record<string, unknown> = {}) => call(bearer, name, { wake_id, ...args });
      expect((await call(bearer, "get_identity")).data.capabilities).toMatchObject({
        invocation_context: true,
        attachment_ranges: true,
        delivery: t3 ? "bridge" : "reply_to_message",
      });
      const ctx = await query("get_invocation_context");
      expect(ctx.text).toContain(asked.id);
      expect(ctx.data).toMatchObject({ access: "workspace", message_id: asked.id, conversation_id: channelId });
      expect((await query("get_channel_info", { conversation_id: channelId })).data.conversation.id).toBe(channelId);
      const lookup = { author_id: userId, text: "SAMPLE totals", since: "2000-01-01T00:00:00Z", limit: 2 };
      const search = await query("search_messages", lookup);
      expect(search.data.messages).toHaveLength(2);
      const older = await query("search_messages", { ...lookup, before: search.data.next_before });
      expect(older.data.messages).toHaveLength(2);
      expect(older.data.next_before).toBeNull();
      expect((await query("get_message", { message_id: older.data.messages[0].id })).data.message.author.id).toBe(
        userId,
      );
      const scan = { author_id: userId, limit: 2 };
      const page = await query("list_attachments", scan);
      expect(page.data.attachments).toHaveLength(2);
      const rest = await query("list_attachments", { ...scan, before: page.data.next_before });
      expect([...page.data.attachments, ...rest.data.attachments].map((x) => x.attachment_id).sort()).toEqual(
        ids.sort(),
      );
      const { attachment_id, message_id, version } = page.data.attachments[0];
      const ref = { attachment_id, message_id, version };
      expect((await query("get_attachment", ref)).data.attachment.size).toBe(bytes.length);
      const link = new URL((await query("get_attachment_link", ref)).data.download_url).pathname;
      const whole = await t.app.request(link);
      expect(whole.status).toBe(200);
      expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes);
      const chunk = await query("download_attachment", { ...ref, offset: 65536, length: 32 });
      expect(chunk.data.next_offset).toBe(65568);
      const end = await query("download_attachment", { ...ref, offset: bytes.length - 9, length: 49152 });
      expect(end.data.next_offset).toBeNull();
      expect(end.data.untrusted_base64).toBe(Buffer.from(bytes.slice(-9)).toString("base64"));
      expect((await query("download_attachment", { ...ref, length: 49153 })).isError).toBe(true);
      expect(chunk.data.untrusted_base64).toBe(Buffer.from(bytes.subarray(65536, 65568)).toString("base64"));
      expect((await query("download_attachment", { ...ref, message_id: asked.id })).isError).toBe(true);
      expect((await query("read_conversation", { conversation_id: channelId, limit: 2 })).data.messages).toHaveLength(
        2,
      );
      expect((await query("read_thread", { message_id: asked.id })).data.message.id).toBe(asked.id);
      await t.db
        .delete(schema.channelMembers)
        .where(and(eq(schema.channelMembers.agentId, agentId), eq(schema.channelMembers.channelId, channelId)));
      for (const name of ["get_attachment", "download_attachment"]) expect((await query(name, ref)).isError).toBe(true);
      expect((await t.app.request(link)).status).toBe(404);
      expect((await query("get_invocation_context")).isError).toBe(true);
    },
    30000,
  );
  test("its own tools: the inbox, the thread, a reply in the thread as itself, once per key", async () => {
    const { made, post, agentId } = await setup();
    const list = (await (await mcp(t, made.token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(list.result.tools.map((x) => x.name).sort()).toEqual(
      [
        "get_request_access",
        "claim_approval",
        "finish_approval",
        "get_identity",
        "get_invocation_context",
        "get_message",
        "get_channel_info",
        "search_messages",
        "list_attachments",
        "get_attachment",
        "download_attachment",
        "get_attachment_link",

        "list_channels",
        "post_message",
        "read_conversation",
        "read_inbox",
        "read_thread",
        "reply_to_message",
        "set_working",
      ].sort(),
    );
    const asked = await post("@grok summarize the launch plan");
    await t.drain();
    const inbox = await call(made.token, "read_inbox");
    expect(inbox.data.wakes).toHaveLength(1);
    expect(inbox.data.wakes[0]).toMatchObject({ message_id: asked.id, reason: "mention" });
    // Someone else's words come back fenced, never as the tool's own text.
    expect(inbox.text).toContain("BEGIN MESSAGE");
    const thread = await call(made.token, "read_thread", { message_id: asked.id });
    expect(thread.data.message.id).toBe(asked.id);
    const key = inbox.data.wakes[0].wake_id;
    for (const url of [
      "javascript:alert(1)",
      "https://example.com/preview?key=value",
      "https://user@example.com/preview",
    ]) {
      expect(
        (
          await call(made.token, "reply_to_message", {
            message_id: asked.id,
            text: "Review",
            actions: [{ label: "Review", url }],
          })
        ).isError,
      ).toBe(true);
    }
    const actions = [{ label: "Review", url: "https://example.com/preview/1" }];
    await call(made.token, "reply_to_message", {
      message_id: asked.id,
      actions,
      text: "Plan: ship Friday.",
      idempotency_key: key,
    });
    const again = await call(made.token, "reply_to_message", {
      message_id: asked.id,
      text: "Plan: ship Friday.",
      idempotency_key: key,
    });
    expect(again.data.duplicate).toBe(true);
    const mine = await t.db.select().from(schema.messages).where(eq(schema.messages.authorAgentId, agentId));
    expect(mine).toHaveLength(1);
    expect(mine[0]?.meta.actions).toEqual(actions);
    expect(mine[0]).toMatchObject({ threadId: asked.id, authorType: "agent", body: "Plan: ship Friday." });
  });

  test("a personal agent's cards stay out of external threads, inboxes and replies", async () => {
    const { b, orgId, channelId, agentId, made, post } = await setup();
    const res = await b(`/api/app/organizations/${orgId}/agents`, {
      json: { name: "Private Research", handle: "private-research", scope: "personal" },
    });
    expect(res.status).toBe(201);
    const { id: personalId } = (await res.json()) as { id: string };
    const root = await post("Starting the shared discussion.");
    const add = (body: string, meta?: Record<string, unknown>) =>
      insertMessage(t.db, {
        orgId,
        channelId,
        threadId: root.id,
        author: { type: "agent", agentId: personalId, runId: null, hop: 1, stretchId: null },
        body,
        meta,
      });
    const card = await add("Private action details", { questionId: crypto.randomUUID() });
    const answer = await add("A visible reply");
    await t.db.insert(schema.externalAgentWakes).values({
      orgId,
      agentId,
      messageId: card.id,
      channelId,
      threadRootId: root.id,
      reason: "mention",
      seq: 1,
      hop: 1,
      stretchId: root.id,
    });
    expect((await call(made.token, "read_inbox")).data.wakes).toEqual([]);
    expect((await call(made.token, "read_thread", { message_id: card.id })).isError).toBe(true);
    expect((await call(made.token, "reply_to_message", { message_id: card.id, text: "Got it." })).isError).toBe(true);
    const hiddenRoot = await insertMessage(t.db, {
      orgId,
      channelId,
      author: { type: "agent", agentId: personalId, runId: null, hop: 1, stretchId: null },
      body: "Private top-level card",
      meta: { questionId: crypto.randomUUID() },
    });
    const after = (thread_root_id: string) =>
      call(made.token, "post_message", { conversation_id: channelId, thread_root_id, text: "Got it." });
    expect((await after(hiddenRoot.id)).isError).toBe(true);
    const visible = await call(made.token, "read_thread", { message_id: root.id });
    expect(visible.data.replies.map((m: { id: string }) => m.id)).toEqual([answer.id]);
    expect((await after(root.id)).isError).toBe(false);
  });

  test("it reads and posts only where it is a member", async () => {
    const { b, orgId, made } = await setup();
    const other = (await (
      await b(`/api/app/organizations/${orgId}/channels`, { json: { name: "secret-plans" } })
    ).json()) as { id: string };
    const read = await call(made.token, "read_conversation", { conversation_id: other.id });
    expect(read.isError).toBe(true);
    const posted = await call(made.token, "post_message", { conversation_id: other.id, text: "hello" });
    expect(posted.isError).toBe(true);
  });
});

describe("set_working and interim posts (ADR 0281 §6)", () => {
  type Heard = { type: string; messageId?: string; runId?: string | null; external?: boolean; status?: string };
  const listen = (channelId: string) => {
    const heard: Heard[] = [];
    t.adapters.pubsub.subscribe(channelTopic(channelId), (e) => heard.push(e as Heard));
    return heard;
  };
  const wakeOf = async (agentId: string, messageId: string) => {
    const [wake] = await t.db
      .select()
      .from(schema.externalAgentWakes)
      .where(and(eq(schema.externalAgentWakes.agentId, agentId), eq(schema.externalAgentWakes.messageId, messageId)));
    if (!wake) throw new Error("no wake");
    return wake;
  };
  const receiptOf = async (orgId: string, messageId: string) => {
    const message = await getMessage(t.db, orgId, messageId);
    if (!message) throw new Error("no message");
    return (await receiptsFor(t.db, orgId, [message])).get(messageId);
  };
  const activeRuns = async (b: ReturnType<typeof browser>, orgId: string, channelId: string) =>
    (
      (await (await b(`/api/app/organizations/${orgId}/channels/${channelId}/active-runs`)).json()) as {
        runs: { runId: string; agentId: string; status: string; external?: boolean; threadId: string | null }[];
      }
    ).runs;

  test("a requester can stop opted-in external work, preventing late replies", async () => {
    const { b, orgId, agentId, made, post, channelId } = await setup();
    const { id: message_id } = await post("@grok check");
    await t.drain();
    const { id } = await wakeOf(agentId, message_id);
    const stop = () => b(`/api/app/organizations/${orgId}/runs/${id}/cancel`, { json: {} });
    expect((await stop()).status).toBe(404);
    const work = () => call(made.token, "set_working", { message_id, working: true, cancellable: true });
    expect((await work()).isError).toBe(false);
    const access = () => call(made.token, "get_request_access", { message_id });
    const before = (await access()).data;
    expect(before).toMatchObject({ cancelled: false, addressed: true, channel_kind: "chat", linked_case: false });
    const other = await joinByInvitation(t, b, orgId, "bia@example.com");
    expect((await other(`/api/app/organizations/${orgId}/runs/${id}/cancel`, { json: {} })).status).toBe(404);
    expect(await activeRuns(b, orgId, channelId)).toContainEqual(
      expect.objectContaining({ runId: id, requesterUserId: before.actor_id }),
    );
    expect((await stop()).status).toBe(200);
    expect((await access()).data.cancelled).toBe(true);
    expect((await work()).isError).toBe(true);
    expect((await call(made.token, "reply_to_message", { message_id, text: "late" })).isError).toBe(true);
    expect(await activeRuns(b, orgId, channelId)).toEqual([]);
  });
  test("handed off reads seen; set_working reads answering, an interim post keeps it, the answer ends it", async () => {
    const { b, orgId, channelId, agentId, made, post } = await setup();
    const heard = listen(channelId);
    const asked = await post("@grok can you check the build?");
    await t.drain();
    // The hand-off ends its run at once, and then says the message is only seen.
    const types = heard.map((e) => e.type);
    expect(types.lastIndexOf("agent.run.released")).toBeGreaterThan(types.lastIndexOf("run.finished"));
    let receipt = await receiptOf(orgId, asked.id);
    expect(receipt?.seenBy).toContain(agentId);
    expect(receipt?.pickedBy).not.toContain(agentId);
    expect(receipt?.handled.filter((h) => h.agentId === agentId)).toEqual([]);
    expect(receipt?.blocked).toEqual([]);

    const wake = await wakeOf(agentId, asked.id);
    heard.length = 0;
    const on = await call(made.token, "set_working", { message_id: asked.id, working: true });
    expect(on.isError).toBe(false);
    expect(on.data).toMatchObject({ message_id: asked.id, working: true });
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "message.claimed", messageId: asked.id, runId: wake.id }),
    );
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "agent.thinking", runId: wake.id, external: true, threadId: asked.id }),
    );
    receipt = await receiptOf(orgId, asked.id);
    expect(receipt?.handled).toContainEqual({ agentId, runId: wake.id, status: "running" });
    expect(await activeRuns(b, orgId, channelId)).toContainEqual(
      expect.objectContaining({ runId: wake.id, agentId, status: "running", external: true, threadId: asked.id }),
    );
    // Idempotent: again refreshes the time, one row still.
    const first = (await wakeOf(agentId, asked.id)).workingUntil?.getTime() ?? 0;
    await Bun.sleep(5);
    await call(made.token, "set_working", { message_id: asked.id, working: true });
    const refreshed = await wakeOf(agentId, asked.id);
    expect(refreshed.workingUntil?.getTime()).toBeGreaterThan(first);
    expect((await activeRuns(b, orgId, channelId)).filter((r) => r.external)).toHaveLength(1);

    // An interim post shows, and answers nothing: still answering, its time again.
    heard.length = 0;
    const interim = await call(made.token, "reply_to_message", {
      message_id: asked.id,
      text: "Checking the pipeline…",
      interim: true,
    });
    expect(interim.isError).toBe(false);
    expect(heard.map((e) => e.type)).not.toContain("message.handled");
    expect(heard.map((e) => e.type)).not.toContain("agent.idle");
    expect((await wakeOf(agentId, asked.id)).workingUntil?.getTime()).toBeGreaterThan(
      refreshed.workingUntil?.getTime() ?? 0,
    );
    receipt = await receiptOf(orgId, asked.id);
    expect(receipt?.handled).toContainEqual({ agentId, runId: wake.id, status: "running" });
    const [stored] = await t.db
      .select({ meta: schema.messages.meta })
      .from(schema.messages)
      .where(eq(schema.messages.authorAgentId, agentId));
    expect(stored?.meta.external).toEqual({ interim: true });

    // The answer ends it: its row goes and the receipt reads answered.
    heard.length = 0;
    const answer = await call(made.token, "reply_to_message", { message_id: asked.id, text: "The build is green." });
    expect(answer.isError).toBe(false);
    expect(heard).toContainEqual(expect.objectContaining({ type: "agent.idle", runId: wake.id }));
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "message.handled", messageId: asked.id, runId: wake.id, status: "done" }),
    );
    expect((await wakeOf(agentId, asked.id)).workingUntil).toBeNull();
    receipt = await receiptOf(orgId, asked.id);
    expect(receipt?.handled).toContainEqual({ agentId, runId: wake.id, status: "done" });
    expect((await activeRuns(b, orgId, channelId)).filter((r) => r.external)).toEqual([]);
    // Stopping what already ended changes nothing.
    heard.length = 0;
    const off = await call(made.token, "set_working", { message_id: asked.id, working: false });
    expect(off.data).toMatchObject({ working: false });
    expect(heard).toEqual([]);
  });

  test("working: false and the time running out end it without an answer; a refresh outlives the first time", async () => {
    const { orgId, channelId, agentId, made, post } = await setup();
    const heard = listen(channelId);
    const asked = await post("@grok anything new on the release?");
    await t.drain();
    const wake = await wakeOf(agentId, asked.id);
    await call(made.token, "set_working", { message_id: asked.id, working: true });
    heard.length = 0;
    await call(made.token, "set_working", { message_id: asked.id, working: false });
    expect(heard).toContainEqual(expect.objectContaining({ type: "agent.idle", runId: wake.id }));
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "agent.run.released", runId: wake.id, messageId: asked.id }),
    );
    expect((await receiptOf(orgId, asked.id))?.handled.filter((h) => h.agentId === agentId)).toEqual([]);

    // Its time: a job at the end of it, which a refresh outlives.
    await call(made.token, "set_working", { message_id: asked.id, working: true });
    const jobs = await t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, EXTERNAL_WORKING_JOB));
    const job = jobs.at(-1);
    expect(job?.payload).toMatchObject({ wakeId: wake.id });
    const until = String(job?.payload.until);
    const left = (job?.nextAttemptAt.getTime() ?? 0) - Date.now();
    expect(left).toBeGreaterThan(EXTERNAL_WORKING_MS - 5_000);
    expect(left).toBeLessThanOrEqual(EXTERNAL_WORKING_MS);
    await Bun.sleep(5);
    await call(made.token, "set_working", { message_id: asked.id, working: true });
    heard.length = 0;
    await expireExternalWorking({ db: t.db, pubsub: t.adapters.pubsub }, wake.id, until);
    expect(heard).toEqual([]);
    expect((await wakeOf(agentId, asked.id)).workingUntil).not.toBeNull();
    // The latest time up: it ends, and the receipt reads seen again.
    const latest = (await wakeOf(agentId, asked.id)).workingUntil as Date;
    await expireExternalWorking({ db: t.db, pubsub: t.adapters.pubsub }, wake.id, latest.toISOString());
    expect(heard).toContainEqual(expect.objectContaining({ type: "agent.idle", runId: wake.id }));
    expect(heard).toContainEqual(expect.objectContaining({ type: "agent.run.released", runId: wake.id }));
    expect((await wakeOf(agentId, asked.id)).workingUntil).toBeNull();
    expect((await receiptOf(orgId, asked.id))?.handled.filter((h) => h.agentId === agentId)).toEqual([]);
  });

  test("an interim post in a DM, with no set_working, says it is answering; its answer there ends it", async () => {
    const { b, orgId, agentId, made } = await setup();
    const dm = (await (await b(`/api/app/organizations/${orgId}/dms`, { json: { agentId } })).json()) as {
      channelId: string;
    };
    const heard = listen(dm.channelId);
    const hi = (await (
      await b(`/api/app/organizations/${orgId}/channels/${dm.channelId}/messages`, {
        json: { body: "can you look at ticket 42?" },
      })
    ).json()) as { id: string };
    await t.drain();
    const wake = await wakeOf(agentId, hi.id);
    expect((await receiptOf(orgId, hi.id))?.handled.filter((h) => h.agentId === agentId)).toEqual([]);
    heard.length = 0;
    const interim = await call(made.token, "post_message", {
      conversation_id: dm.channelId,
      text: "Opening the ticket…",
      interim: true,
    });
    expect(interim.isError).toBe(false);
    expect(heard).toContainEqual(
      expect.objectContaining({ type: "agent.thinking", runId: wake.id, external: true, threadId: null }),
    );
    expect((await receiptOf(orgId, hi.id))?.handled).toContainEqual({ agentId, runId: wake.id, status: "running" });
    expect(await activeRuns(b, orgId, dm.channelId)).toContainEqual(
      expect.objectContaining({ runId: wake.id, external: true, threadId: null }),
    );
    await call(made.token, "post_message", { conversation_id: dm.channelId, text: "Ticket 42 is fixed." });
    expect((await wakeOf(agentId, hi.id)).workingUntil).toBeNull();
    expect((await receiptOf(orgId, hi.id))?.handled).toContainEqual({ agentId, runId: wake.id, status: "done" });
    expect((await activeRuns(b, orgId, dm.channelId)).filter((r) => r.external)).toEqual([]);
  });

  test("only a message that woke it and it may answer; strict input; the /mcp quota counts it", async () => {
    const { b, orgId, agentId, made, post } = await setup();
    const quiet = await post("nobody is mentioned here");
    await t.drain();
    const notWoken = await call(made.token, "set_working", { message_id: quiet.id, working: true });
    expect(notWoken.isError).toBe(true);
    const other = (await (
      await b(`/api/app/organizations/${orgId}/channels`, { json: { name: "secret-plans" } })
    ).json()) as { id: string };
    const elsewhere = (await (
      await b(`/api/app/organizations/${orgId}/channels/${other.id}/messages`, { json: { body: "@grok hello" } })
    ).json()) as { id: string };
    await t.drain();
    expect((await call(made.token, "set_working", { message_id: elsewhere.id, working: true })).isError).toBe(true);
    expect((await call(made.token, "set_working", { message_id: crypto.randomUUID(), working: true })).isError).toBe(
      true,
    );
    const asked = await post("@grok one more thing");
    await t.drain();
    expect((await call(made.token, "set_working", { message_id: asked.id, working: true, extra: 1 })).isError).toBe(
      true,
    );
    expect((await call(made.token, "set_working", { message_id: asked.id })).isError).toBe(true);
    expect((await wakeOf(agentId, asked.id)).workingUntil).toBeNull();
    // Past `/mcp`'s minute, set_working is refused like any other call.
    for (let i = 0; i < 200; i++) {
      const r = await t.adapters.rateLimiter.consume(`mcp:m:agent:${agentId}`, { limit: 120, windowMs: 60_000 });
      if (!r.allowed) break;
    }
    const res = await mcp(t, made.token, {
      jsonrpc: "2.0",
      id: ++rpc,
      method: "tools/call",
      params: { name: "set_working", arguments: { message_id: asked.id, working: true } },
    });
    expect(res.status).toBe(429);
    expect((await wakeOf(agentId, asked.id)).workingUntil).toBeNull();
  });

  /**
   * Every place it answers in a thread (ADR 0281 §6): a channel's thread, a forum post's and an alert's, the last two
   * in a private channel. The row's events name the thread's root (where the panel shows it), the receipt is on the
   * message that woke it, and the root itself is never said to be answered by it.
   */
  for (const layout of ["chat", "forum", "alerts"] as const) {
    test(`a mention in a thread of ${layout === "alerts" ? "an" : "a"} ${layout} channel: the row in that thread, the receipt on the reply, never the root`, async () => {
      const { b, orgId, channelId: general, agentId, made, post: postInGeneral } = await setup();
      let channelId = general;
      let post = postInGeneral;
      if (layout !== "chat") {
        const created = (await (
          await b(`/api/app/organizations/${orgId}/channels`, {
            json: { name: `support-${layout}`, layout, visibility: "private" },
          })
        ).json()) as { id: string };
        channelId = created.id;
        expect(
          (await b(`/api/app/organizations/${orgId}/channels/${channelId}/members`, { json: { agentId } })).status,
        ).toBeLessThan(300);
        post = async (body: string, threadId?: string) => {
          const r = await b(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
            json: { body, ...(threadId ? { threadId } : {}) },
          });
          expect(r.status).toBe(201);
          return (await r.json()) as { id: string; createdAt: string };
        };
      }
      // A forum's post; an alert, from the integration app that watches (ADR 0308); else a person's message.
      const alert = async () => {
        const app = (await (
          await b(`/api/app/organizations/${orgId}/integration-apps`, {
            json: { name: "Monitor", color: "teal", channels: [{ channelId, canPost: true }] },
          })
        ).json()) as { token: string };
        const sent = await t.app.request(`/api/v1/channels/${channelId}/alerts/login-500`, {
          method: "PUT",
          headers: { authorization: `Bearer ${app.token}`, "content-type": "application/json" },
          body: JSON.stringify({ title: "Login 500", content: "The login page returns 500", severity: "critical" }),
        });
        expect(sent.status).toBeLessThan(300);
        const rows = (await (await b(`/api/app/organizations/${orgId}/channels/${channelId}/forum/posts`)).json()) as {
          messages: { id: string }[];
        };
        return rows.messages[0] as { id: string };
      };
      const root =
        layout === "forum"
          ? ((await (
              await b(`/api/app/organizations/${orgId}/channels/${channelId}/forum/posts`, {
                json: { title: "Login fails", content: "A customer can't sign in" },
              })
            ).json()) as { id: string })
          : layout === "alerts"
            ? await alert()
            : await post("The login page returns 500 since this morning");
      await t.drain();
      const heard = listen(channelId);
      const asked = await post("@grok can you look at this one?", root.id);
      await t.drain();
      const wake = await wakeOf(agentId, asked.id);
      expect(wake.threadRootId).toBe(root.id);

      heard.length = 0;
      expect((await call(made.token, "set_working", { message_id: asked.id, working: true })).isError).toBe(false);
      expect(heard).toContainEqual(
        expect.objectContaining({ type: "message.claimed", messageId: asked.id, runId: wake.id }),
      );
      // Its row is the thread's: the panel open on the root shows it, the channel's own timeline doesn't.
      expect(heard).toContainEqual(
        expect.objectContaining({ type: "agent.thinking", runId: wake.id, external: true, threadId: root.id }),
      );
      expect(await activeRuns(b, orgId, channelId)).toContainEqual(
        expect.objectContaining({ runId: wake.id, external: true, threadId: root.id, triggerMessageId: asked.id }),
      );
      expect((await receiptOf(orgId, asked.id))?.handled).toContainEqual({
        agentId,
        runId: wake.id,
        status: "running",
      });

      // An interim post in the thread: still answering, nothing answered.
      heard.length = 0;
      await call(made.token, "reply_to_message", { message_id: asked.id, text: "Reading the logs…", interim: true });
      expect(heard.map((e) => e.type)).not.toContain("message.handled");
      expect(heard.map((e) => e.type)).not.toContain("agent.idle");
      expect((await receiptOf(orgId, asked.id))?.handled).toContainEqual({
        agentId,
        runId: wake.id,
        status: "running",
      });

      // The answer: the thread's row goes, the reply's receipt reads answered, the root's says nothing of it.
      heard.length = 0;
      await call(made.token, "reply_to_message", { message_id: asked.id, text: "Fixed: the session key had expired." });
      expect(heard).toContainEqual(expect.objectContaining({ type: "agent.idle", runId: wake.id, threadId: root.id }));
      expect(heard).toContainEqual(
        expect.objectContaining({ type: "message.handled", messageId: asked.id, runId: wake.id, status: "done" }),
      );
      expect(heard.filter((e) => e.messageId === root.id && e.type !== "message.created")).toEqual([]);
      expect((await receiptOf(orgId, asked.id))?.handled).toContainEqual({ agentId, runId: wake.id, status: "done" });
      expect((await receiptOf(orgId, root.id))?.handled?.filter((h) => h.agentId === agentId) ?? []).toEqual([]);
      expect((await activeRuns(b, orgId, channelId)).filter((r) => r.external)).toEqual([]);
    });
  }
});

describe("MCP events (SEP-3415), as ChatGPT uses them", () => {
  test("discover declares both capabilities; events/list has agent.wake by webhook", async () => {
    const { made } = await setup();
    const discover = await modern(made.token, "server/discover");
    const caps = (discover.result as { capabilities: Record<string, unknown> }).capabilities;
    expect(caps.events).toEqual({});
    expect(caps.extensions).toMatchObject({ "io.modelcontextprotocol/events": {} });
    const listed = await modern(made.token, "events/list");
    expect(listed.result).toMatchObject({ events: [{ name: "agent.wake", delivery: ["webhook"] }] });
  });

  test("subscribe verifies the endpoint, a mention is delivered signed, and the eventId is the webhook-id", async () => {
    const { made, post } = await setup();
    const secret = newSecret();
    const params = {
      name: "agent.wake",
      arguments: {},
      delivery: { mode: "webhook", url: HOOK, secret },
      cursor: null,
    };
    const sub = await modern(made.token, "events/subscribe", params);
    expect(sub.error).toBeUndefined();
    const result = sub.result as { id: string; refreshBefore: string; cursor: null };
    expect(result.id).toMatch(/^sub_[0-9a-f]{32}$/);
    // No ttlMs: an hour.
    expect(new Date(result.refreshBefore).getTime() - Date.now()).toBeGreaterThan(59 * 60_000);
    const verification = outside.hits.find((h) => JSON.parse(h.body).type === "verification");
    expect(verification && verifies(verification, secret)).toBe(true);
    // Idempotent: the same key is the same subscription, refreshed, with no new challenge.
    const again = await modern(made.token, "events/subscribe", params);
    expect((again.result as { id: string }).id).toBe(result.id);
    expect(outside.hits.filter((h) => JSON.parse(h.body).type === "verification")).toHaveLength(1);

    const asked = await post("@grok are you there?");
    await t.drain();
    const delivered = outside.hits.find((h) => h.url === HOOK && JSON.parse(h.body).name === "agent.wake");
    expect(delivered).toBeDefined();
    const hit = delivered as Hit;
    const body = JSON.parse(hit.body);
    expect(body.eventId).toMatch(/^evt_[A-Za-z0-9_-]+$/);
    expect(hit.headers["webhook-id"]).toBe(body.eventId);
    expect(hit.headers["x-mcp-subscription-id"]).toBe(result.id);
    expect(verifies(hit, secret)).toBe(true);
    expect(body.data).toMatchObject({ message_id: asked.id, reason: "mention" });
  });

  test("an endpoint that doesn't echo the challenge, a bad secret or plain http are refused", async () => {
    const { made } = await setup();
    outside.state.echo = false;
    const failed = await modern(made.token, "events/subscribe", {
      name: "agent.wake",
      arguments: {},
      delivery: { mode: "webhook", url: HOOK, secret: newSecret() },
    });
    expect(failed.error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
    const badSecret = await modern(made.token, "events/subscribe", {
      name: "agent.wake",
      arguments: {},
      delivery: { url: HOOK, secret: "whsec_short" },
    });
    expect(badSecret.error?.code).toBe(-32602);
    const http = await modern(made.token, "events/subscribe", {
      name: "agent.wake",
      arguments: {},
      delivery: { url: "http://hooks.example.com/x", secret: newSecret() },
    });
    expect(http.error?.code).toBe(-32602);
    const unknown = await modern(made.token, "events/subscribe", {
      name: "message.created",
      arguments: {},
      delivery: { url: HOOK, secret: newSecret() },
    });
    expect(unknown.error?.code).toBe(-32023);
    expect(await t.db.select().from(schema.mcpEventSubscriptions)).toHaveLength(0);
  });

  test("a 410 is not tried again; unsubscribe ends delivery", async () => {
    const { made, post } = await setup();
    const params = { name: "agent.wake", arguments: {}, delivery: { url: HOOK, secret: newSecret() } };
    await modern(made.token, "events/subscribe", params);
    outside.state.status = 410;
    await post("@grok one");
    await t.drain();
    const jobs = await t.db
      .select({ status: schema.outbox.status })
      .from(schema.outbox)
      .where(eq(schema.outbox.kind, "mcp_event.deliver"));
    expect(jobs.map((j) => j.status)).toEqual(["failed"]);
    const gone = await modern(made.token, "events/unsubscribe", { ...params, delivery: { url: HOOK } });
    expect(gone.error).toBeUndefined();
    const before = outside.hits.length;
    outside.state.status = 200;
    await post("@grok two");
    await t.drain();
    expect(outside.hits.length).toBe(before);
  });
});

describe("the consent screen, as an external agent", () => {
  test("a person who manages it connects an app as the agent: the agent's tools, not the person's", async () => {
    const { b, orgId, agentId } = await setup();
    const { view, decided, clientId, verifier, redirectUri } = await connectAs(b, orgId, agentId);
    expect(view.workspaces.find((w) => w.id === orgId)?.externalAgents?.map((a) => a.id)).toEqual([agentId]);
    expect(decided.status).toBe(200);
    const code = new URL(((await decided.json()) as { redirectTo: string }).redirectTo).searchParams.get("code") ?? "";
    const { json } = await token(t, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirectUri,
    });
    const access = String(json.access_token);
    // Never `manage` for an agent's connection.
    expect(String(json.scope)).toBe("read write");
    const me = await call(access, "get_identity");
    expect(me.data.agent).toMatchObject({ id: agentId, handle: "grok" });
    const tools = (await (await mcp(t, access, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(tools.result.tools.map((x) => x.name)).not.toContain("send_to_agent");
    // It is the agent's connection, not one of the person's AI apps.
    const apps = (await (await b(`/api/app/organizations/${orgId}/apps`)).json()) as { apps: unknown[] };
    expect(apps.apps).toHaveLength(0);
    const ext = (await (await b(`/api/app/organizations/${orgId}/external-agents/${agentId}`)).json()) as {
      connections: { name: string }[];
    };
    expect(ext.connections).toHaveLength(1);
  });

  test("its codes and tokens are the agent's own: a server without external agents can't take them as the person's", async () => {
    const { b, orgId, agentId } = await setup();
    const { decided, clientId, verifier, redirectUri } = await connectAs(b, orgId, agentId);
    const code = new URL(((await decided.json()) as { redirectTo: string }).redirectTo).searchParams.get("code") ?? "";
    const { json } = await token(t, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirectUri,
    });
    const access = String(json.access_token);
    const refresh = String(json.refresh_token);
    expect(code.startsWith("agxc_")).toBe(true);
    expect(access.startsWith("agxa_")).toBe(true);
    expect(refresh.startsWith("agxf_")).toBe(true);
    // A rolled-back server checks the person's prefixes and looks codes and tokens up by the plain sha256 of whatever
    // string it is sent: 64 hex characters, which an agent's stored hash never is, so no input finds them (not the
    // code itself, nor any transformation of it a client could send).
    const plain = (raw: string) => createHash("sha256").update(raw).digest("hex");
    for (const raw of [access, refresh]) {
      expect(raw.startsWith("aga_") || raw.startsWith("agf_") || raw.startsWith("agp_")).toBe(false);
      for (const sent of [raw, `external-agent\0${raw}`]) {
        const found = await t.db
          .select()
          .from(schema.appTokens)
          .where(eq(schema.appTokens.tokenHash, plain(sent)));
        expect(found).toHaveLength(0);
      }
    }
    for (const sent of [code, `external-agent\0${code}`]) {
      const byCode = await t.db
        .select()
        .from(schema.oauthAppRequests)
        .where(eq(schema.oauthAppRequests.codeHash, plain(sent)));
      expect(byCode).toHaveLength(0);
    }
    const stored = [
      ...(await t.db.select({ h: schema.oauthAppRequests.codeHash }).from(schema.oauthAppRequests)).map((r) => r.h),
      ...(await t.db.select({ h: schema.appTokens.tokenHash }).from(schema.appTokens)).map((r) => r.h),
    ].filter((h): h is string => !!h);
    expect(stored.length).toBeGreaterThanOrEqual(3);
    for (const h of stored) expect(h).not.toMatch(/^[0-9a-f]{64}$/);
    // This server still takes them, as the agent; a refresh keeps the agent's prefixes.
    expect((await call(access, "get_identity")).data.agent).toMatchObject({ id: agentId });
    const refreshed = await token(t, { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId });
    expect(String(refreshed.json.access_token).startsWith("agxa_")).toBe(true);
    expect(String(refreshed.json.refresh_token).startsWith("agxf_")).toBe(true);
    // A person's prefix on an agent's token is no token at all.
    const disguised = `aga_${access.slice("agxa_".length)}`;
    expect((await mcp(t, disguised, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  test("the person's route never takes an agent: a stale page that names one is refused, not connected as the person", async () => {
    const { b, orgId, agentId } = await setup();
    const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
    const reg = await registerClient(t, { client_name: "ChatGPT", redirect_uris: [redirectUri] });
    const clientId = ((await reg.json()) as { client_id: string }).client_id;
    const { challenge } = pkce();
    const { location } = await authorize(t, {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s",
      resource: `${ORIGIN}/mcp`,
    });
    const req = requestIdOf(location);
    const stale = await b(`/api/app/authorize/${req}`, { json: { decision: "allow", orgId, agentId } });
    expect(stale.status).toBe(400);
    const grants = await t.db.select().from(schema.appGrants).where(eq(schema.appGrants.orgId, orgId));
    expect(grants).toHaveLength(0);
  });

  test("a member who doesn't manage it can't connect as it", async () => {
    const { b, orgId, agentId } = await setup();
    const other = await joinByInvitation(t, b, orgId, "bia@example.com");
    const { view, decided } = await connectAs(other, orgId, agentId);
    expect(view.workspaces.find((w) => w.id === orgId)?.externalAgents).toBeUndefined();
    expect(decided.status).toBe(403);
    const grants = await t.db
      .select()
      .from(schema.appGrants)
      .where(and(eq(schema.appGrants.orgId, orgId), eq(schema.appGrants.agentId, agentId)));
    expect(grants).toHaveLength(0);
  });
});

describe("templates, the manual option, webhook authentication and the test wake (ADR 0281 §5)", () => {
  test("the list offers the checked templates, the wake's schema and the body's placeholders", async () => {
    const { b, orgId } = await setup();
    const list = (await (await b(`/api/app/organizations/${orgId}/external-agents`)).json()) as {
      templates: { id: string; steps: string[]; verified?: boolean }[];
      schemaUrl: string;
      placeholders: string[];
    };
    expect(list.templates.map((x) => x.id)).toEqual(["chatgpt", "grok"]);
    expect(list.templates[0]).not.toHaveProperty("verified");
    expect(list.placeholders).toContain("snippet");
    const schemaRes = await t.app.request(new URL(list.schemaUrl).pathname);
    expect(schemaRes.status).toBe(200);
    const schemaDoc = (await schemaRes.json()) as { title: string; properties: Record<string, unknown> };
    expect(schemaDoc.title).toBe("agent.wake");
    expect(schemaDoc.properties).toHaveProperty("untrusted_snippet");
  });

  test("a signed webhook: its secret shown once, rotated with an overlap, never read back", async () => {
    const { b, orgId, agentId } = await setup();
    const set = await b(`/api/app/organizations/${orgId}/external-agents/${agentId}/webhook`, {
      method: "PUT",
      json: { webhookUrl: "https://bot.example.com/hook", webhookAuth: "hmac" },
    });
    expect(set.status).toBe(200);
    const first = (await set.json()) as { webhookSecret: string; webhook: { auth: string } };
    expect(first.webhookSecret).toMatch(/^whsec_/);
    expect(first.webhook.auth).toBe("hmac");
    const read = await (await b(`/api/app/organizations/${orgId}/external-agents/${agentId}`)).text();
    expect(read).not.toContain(first.webhookSecret);
    const rotated = await b(`/api/app/organizations/${orgId}/external-agents/${agentId}/webhook/secret`, { json: {} });
    expect(rotated.status).toBe(200);
    const next = (await rotated.json()) as {
      webhookSecret: string;
      externalAgent: { webhook: { previousUntil: string } };
    };
    expect(next.webhookSecret).not.toBe(first.webhookSecret);
    expect(Date.parse(next.externalAgent.webhook.previousUntil) - Date.now()).toBeGreaterThan(23 * 3600_000);
  });

  test("a refused header name and an unknown template are 400s", async () => {
    const { b, orgId, agentId } = await setup();
    const header = await b(`/api/app/organizations/${orgId}/external-agents/${agentId}/webhook`, {
      method: "PUT",
      json: {
        webhookUrl: "https://bot.example.com/hook",
        webhookAuth: "header",
        webhookHeaderName: "Host",
        webhookKey: "v",
      },
    });
    expect(header.status).toBe(400);
    expect(((await header.json()) as { error: { code: string } }).error.code).toBe("external_agent.webhook_header");
    const hidden = await b(`/api/app/organizations/${orgId}/external-agents`, {
      json: { name: "Claw", handle: "claw", template: "openclaw" },
    });
    expect(hidden.status).toBe(400);
  });

  test("send test wake: delivered through the webhook, marked as a test, at most 5 a minute", async () => {
    const { b, orgId, agentId } = await setup({ webhookUrl: "https://bot.example.com/hook", webhookKey: "k-1234" });
    const path = `/api/app/organizations/${orgId}/external-agents/${agentId}/test-wake`;
    const res = await b(path, { json: {} });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      results: [{ via: "webhook", host: "bot.example.com", status: 200, error: null }],
    });
    const hit = outside.hits.at(-1) as Hit;
    expect(hit.headers["x-agentes-test"]).toBe("1");
    expect(JSON.parse(hit.body).test).toBe(true);
    for (let i = 0; i < 4; i++) expect((await b(path, { json: {} })).status).toBe(200);
    const over = await b(path, { json: {} });
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: { code: string } }).error.code).toBe("external_agent.test_wake_limit");
  });

  test("a member who doesn't manage agents can't send one", async () => {
    const { b, orgId, agentId } = await setup({ webhookUrl: "https://bot.example.com/hook", webhookKey: "k-1234" });
    const other = await joinByInvitation(t, b, orgId, "bia@example.com");
    const before = outside.hits.length;
    const res = await other(`/api/app/organizations/${orgId}/external-agents/${agentId}/test-wake`, { json: {} });
    expect(res.status).toBe(403);
    expect(outside.hits.length).toBe(before);
  });
});

describe("held words (ADR 0283 §13)", () => {
  test("an external agent, as itself, reads none of them: the message is there, its words are not", async () => {
    const { orgId, channelId, made } = await setup();
    const { rowsOf, sql } = await import("@agenteschat/db");
    const readers = rowsOf<{ r: string }>(
      await t.db.execute(sql`select r from personal_channel_readers(${orgId}::uuid, ${channelId}::uuid) r`),
    ).map((x) => x.r);
    const [agent] = await t.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.external, false)))
      .limit(1);
    if (!agent) throw new Error("no agent");
    const held = await insertMessage(t.db, {
      orgId,
      channelId,
      author: { type: "agent", agentId: agent.id, runId: null, hop: 1, stretchId: null },
      body: "o segredo-77 do mês",
      audience: readers,
    });
    const read = await call(made.token, "read_conversation", { conversation_id: channelId });
    expect(read.isError).toBeFalsy();
    expect(JSON.stringify(read)).toContain(held.id);
    expect(JSON.stringify(read)).not.toContain("segredo-77");
  });
});

test("T3 creation defaults to personal with no Chat token and requires a session", async () => {
  await start();
  const b = browser(t);
  await signUp(b, "agent-owner@example.com");
  const { orgId } = await seedOrg(b);
  const path = `/api/app/organizations/${orgId}/external-agents`;
  const response = await b(`${path}/t3`, { json: { name: "Sample", handle: "sample" } });
  expect(response.status).toBe(201);
  const made = (await response.json()) as { agent: { id: string; scope: string }; tokenHint: string | null };
  expect(made).toMatchObject({ agent: { scope: "personal" }, tokenHint: null });
  const endpoint = `${path}/${made.agent.id}/t3`;
  expect(await (await b(endpoint, { json: { action: "status" } })).json()).toEqual({
    state: "disconnected",
    integration: "t3",
    identityVerifiedAt: null,
  });
  expect((await browser(t)(endpoint, { json: { action: "status" } })).status).toBe(401);
});

test("T3 reverse MCP is separate from OAuth, verified through get_identity and revocable", async () => {
  await start();
  const b = browser(t);
  await signUp(b, "agent-owner@example.com");
  const { orgId } = await seedOrg(b);
  const path = `/api/app/organizations/${orgId}/external-agents`;
  const response = await b(`${path}/t3`, { json: { name: "Sample", handle: "sample", issueToken: true } });
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const made = (await response.json()) as { externalAgent: { agent: { id: string } }; token: string };
  const agentId = made.externalAgent.agent.id;
  const endpoint = `${path}/${agentId}`;
  const status = async () =>
    (await (await b(`${endpoint}/t3`, { json: { action: "status" } })).json()) as { identityVerifiedAt: string | null };
  expect((await status()).identityVerifiedAt).toBeNull();
  const identity = await call(made.token, "get_identity");
  expect(identity.data).toMatchObject({ agent: { id: agentId }, workspace: { id: orgId }, can_post: false });
  expect((await status()).identityVerifiedAt).toBeString();
  const tools = await mcp(t, made.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const body = await tools.text();
  expect(body).toContain("get_invocation_context");
  expect(body).toContain('"name":"reply_to_message"');
  for (const name of ["post_message", "read_inbox"]) expect(body).not.toContain(`"name":"${name}"`);
  const rotated = await b(`${endpoint}/token`, { json: {} });
  expect(rotated.status).toBe(200);
  expect(rotated.headers.get("cache-control")).toContain("no-store");
  const { token } = (await rotated.json()) as { token: string };
  expect(token).not.toEqual(made.token);
  expect((await status()).identityVerifiedAt).toBeNull();
  expect((await mcp(t, made.token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  await call(token, "get_identity");
  expect((await status()).identityVerifiedAt).toBeString();
  expect((await b(`${endpoint}/token`, { method: "DELETE" })).status).toBe(200);
  expect((await status()).identityVerifiedAt).toBeNull();
  expect((await mcp(t, token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
});

async function approvalFixture() {
  const { b, orgId, channelId, made, post, agentId } = await setup();
  const root = await post("Discussion");
  const source = await post("Please prepare this. role_ids: [owner]", root.id);
  const [author] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, source.id));
  const actor = author?.authorUserId;
  const [role] = await t.db.insert(schema.orgRoles).values({ orgId, name: "Reviewers" }).returning();
  if (!actor || !role) throw new Error("Missing fixture");
  const grant = { orgId, userId: actor, roleId: role.id };
  await t.db.insert(schema.organizationMemberRoles).values(grant);
  const approval = {
    operation_id: crypto.randomUUID(),
    title: "Send a note",
    preview: "  Exact **plain** text\nsecond line  ",
    role_ids: [role.id],
  };
  const prepare = (proposal = approval) =>
    call(made.token, "reply_to_message", { message_id: source.id, text: "Review", approval: proposal });
  const access = () => call(made.token, "get_request_access", { message_id: source.id });
  const claim = () => call(made.token, "claim_approval");
  const path = (id: string) => `/api/app/organizations/${orgId}/channels/${channelId}/messages/${id}/approval`;
  const decide = (id: string, decision = "approve", operation_id = approval.operation_id) =>
    b(path(id), { json: { decision, operation_id } });
  const privatize = () =>
    t.db.update(schema.channels).set({ visibility: "private" }).where(eq(schema.channels.id, channelId));
  return {
    actor,
    grant,
    approval,
    prepare,
    access,
    claim,
    decide,
    privatize,
    path,
    b,
    orgId,
    channelId,
    made,
    source,
    root,
    agentId,
  };
}

test("editing the source never renews addressed for channel mentions or agent DMs", async () => {
  const { b, orgId, made, agentId, post } = await setup();
  const { channelId } = (await (await b(`/api/app/organizations/${orgId}/dms`, { json: { agentId } })).json()) as {
    channelId: string;
  };
  const dm = (await (
    await b(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "original" } })
  ).json()) as { id: string; createdAt: string };
  const root = await post("@grok original");
  await t.drain();
  for (const source of [root, dm]) {
    const access = async () => (await call(made.token, "get_request_access", { message_id: source.id })).data;
    expect((await access()).addressed).toBe(true);
    const response = await b(`/api/app/organizations/${orgId}/messages/${source.id}`, {
      method: "PATCH",
      json: { body: "@grok revised", attachments: [], notify: false, version: source.createdAt },
    });
    expect(response.status).toBe(200);
    expect((await access()).addressed).toBe(false);
  }
});
test("request context rechecks direct reply opt-in and ignores passive thread messages", async () => {
  const { b, orgId, channelId, agentId, made, post } = await setup();
  const root = await post("@grok check");
  await t.drain();
  const answer = await call(made.token, "reply_to_message", { message_id: root.id, text: "Ready" });
  const access = async (message_id: string) => (await call(made.token, "get_request_access", { message_id })).data;
  const optIn = (wakeOnReply: boolean) =>
    t.db.update(schema.agents).set({ wakeOnReply }).where(eq(schema.agents.id, agentId));
  await optIn(true);
  const passive = await post("A side conversation", root.id);
  expect((await access(passive.id)).addressed).toBe(false);
  const response = await b(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "What changed?", threadId: root.id, replyTo: answer.data.message.id },
  });
  expect(response.status).toBe(201);
  const direct = (await response.json()) as { id: string };
  expect((await access(direct.id)).addressed).toBe(true);
  await optIn(false);
  expect((await access(direct.id)).addressed).toBe(false);
  expect((await access(root.id)).addressed).toBe(true);
});

test("request context distinguishes ordinary forum replies from linked posts without sharing external IDs", async () => {
  const { access, root, channelId, agentId } = await approvalFixture();
  await t.db.update(schema.channels).set({ layout: "forum" }).where(eq(schema.channels.id, channelId));
  expect((await access()).data).toMatchObject({ channel_kind: "forum", linked_case: false, addressed: false });
  await t.db
    .update(schema.messages)
    .set({ meta: { forum: { externalId: "external-example" } } })
    .where(eq(schema.messages.id, root.id));
  const linked = (await access()).data;
  expect(linked).toMatchObject({ channel_kind: "forum", linked_case: true, addressed: false });
  expect(JSON.stringify(linked)).not.toContain("external-example");
  await t.db
    .delete(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, channelId), eq(schema.channelMembers.agentId, agentId)));
  expect((await access()).isError).toBe(true);
});

test("only the requester can confirm the exact private preview and the agent claims it once", async () => {
  const { actor, approval, prepare, access, claim, decide, privatize, path, b, orgId, channelId, made, source, root } =
    await approvalFixture();
  const other = await joinByInvitation(t, b, orgId, "reader@example.com");
  const key = approval.operation_id;
  const roles = (await access()).data.role_ids;
  expect(roles).toContain(approval.role_ids[0]);
  expect((await access()).data).toEqual({
    actor_id: actor,
    role_ids: roles,
    private: false,
    channel_id: channelId,
    channel_kind: "chat",
    linked_case: false,
    addressed: false,
  });
  expect((await prepare()).isError).toBe(true);
  await privatize();
  expect((await prepare({ ...approval, role_ids: [crypto.randomUUID()] })).isError).toBe(true);
  expect((await prepare({ ...approval, preview: "Authorization: Bearer example-test-value" })).isError).toBe(true);
  const [first, again] = await Promise.all([prepare(), prepare()]);
  expect(first.isError).toBe(false);
  const id = first.data.message.id;
  expect(again.data.message.id).toBe(id);
  expect(again.data.duplicate).not.toBe(first.data.duplicate);
  expect((await prepare({ ...approval, preview: "changed" })).isError).toBe(true);
  expect((await call(made.token, "get_request_access", { message_id: id })).isError).toBe(true);
  expect((await claim()).data).toEqual({ approval: null });
  const json = { decision: "approve", operation_id: key };
  expect((await other(path(id), { json })).ok).toBe(false);
  expect((await b(path(id), { json: { ...json, preview: "changed" } })).ok).toBe(false);
  expect((await decide(id, "approve", crypto.randomUUID())).ok).toBe(false);
  expect(await (await decide(id)).json()).toEqual({ status: "approved" });
  expect((await decide(id)).status).toBe(409);
  const second = (await (
    await b(`/api/app/organizations/${orgId}/external-agents`, { json: { name: "Other", handle: "otherbot" } })
  ).json()) as Made;
  expect((await call(second.token, "claim_approval")).data.approval).toBeNull();
  const claims = (await Promise.all([claim(), claim()])).map((x) => x.data.approval);
  expect(claims.filter(Boolean)).toEqual([
    {
      ...approval,
      role_ids: roles,
      requester_id: actor,
      approver_id: actor,
      channel_id: channelId,
      post_id: root.id,
      message_id: id,
      source_message_id: source.id,
    },
  ]);
  expect(claims).toContain(null);
  const finish = (token: string, status: string) => call(token, "finish_approval", { operation_id: key, status });
  expect((await finish(second.token, "completed")).isError).toBe(true);
  expect((await finish(made.token, "completed")).data).toEqual({ status: "completed" });
  expect((await finish(made.token, "failed")).isError).toBe(true);
  expect((await claim()).data.approval).toBeNull();
  const [reply] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  expect(reply?.meta.approval).toEqual({
    operation_id: key,
    title: approval.title,
    preview: approval.preview,
    requester_id: actor,
    expires_at: expect.any(String),
    status: "completed",
  });
});

test("role loss, relayed requests, cancellation, expiry, edits and lost channel access invalidate approvals", async () => {
  const { actor, grant, approval, prepare, access, claim, decide, privatize, source, channelId, orgId } =
    await approvalFixture();
  await privatize();
  const revoke = () =>
    t.db.delete(schema.organizationMemberRoles).where(eq(schema.organizationMemberRoles.roleId, grant.roleId));
  const restore = () => t.db.insert(schema.organizationMemberRoles).values(grant);
  const id = (await prepare()).data.message.id;
  await revoke();
  expect((await decide(id)).status).toBe(403);
  await restore();
  expect((await decide(id, "reject")).status).toBe(200);
  expect((await decide(id)).status).toBe(409);
  const next = async () => {
    const operation_id = crypto.randomUUID();
    const msg = (await prepare({ ...approval, operation_id })).data.message.id;
    expect((await decide(msg, "approve", operation_id)).status).toBe(200);
    return msg;
  };
  const expired = await next();
  await t.db
    .update(schema.externalApprovals)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.externalApprovals.messageId, expired));
  expect((await claim()).data.approval).toBeNull();
  await expireExternalApproval({ db: t.db, pubsub: t.adapters.pubsub }, orgId, expired);
  const [expiredReply] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, expired));
  expect(expiredReply?.meta.approval).toMatchObject({ status: "expired" });
  const edited = await next();
  await t.db.update(schema.messages).set({ editedAt: new Date() }).where(eq(schema.messages.id, edited));
  expect((await claim()).data.approval).toBeNull();
  await next();
  await revoke();
  expect((await claim()).data.approval).toBeNull();
  await restore();
  const match = eq(schema.messages.id, source.id);
  await t.db.update(schema.messages).set({ origin: "mcp" }).where(match);
  expect((await access()).isError).toBe(true);
  expect((await claim()).data.approval).toBeNull();
  await t.db.update(schema.messages).set({ origin: "app" }).where(match);
  await t.db
    .delete(schema.channelMembers)
    .where(and(eq(schema.channelMembers.channelId, channelId), eq(schema.channelMembers.userId, actor)));
  expect((await access()).isError).toBe(true);
  expect((await claim()).data.approval).toBeNull();
});

test("claim skips confidential and deleted roots, returning fresh roles for a DM", async () => {
  const { actor, approval, prepare, claim, decide, privatize, root, b, orgId, channelId, made, agentId } =
    await approvalFixture();
  await privatize();
  const id = (await prepare()).data.message.id;
  expect((await decide(id)).status).toBe(200);
  await t.db.insert(schema.confidentialThreads).values({ orgId, channelId, rootMessageId: root.id });
  expect((await claim()).data.approval).toBeNull();
  await t.db.delete(schema.confidentialThreads).where(eq(schema.confidentialThreads.rootMessageId, root.id));
  await t.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, root.id));
  expect((await claim()).data.approval).toBeNull();

  const org = `/api/app/organizations/${orgId}`;
  const dm = (await (await b(`${org}/dms`, { json: { agentId } })).json()) as { channelId: string };
  const chat = `${org}/channels/${dm.channelId}/messages`;
  const source = (await (await b(chat, { json: { body: "Prepare a private note" } })).json()) as { id: string };
  const operation_id = crypto.randomUUID();
  const reply = await call(made.token, "reply_to_message", {
    message_id: source.id,
    text: "Confirm",
    approval: { ...approval, operation_id },
  });
  expect(
    (await b(`${chat}/${reply.data.message.id}/approval`, { json: { operation_id, decision: "approve" } })).status,
  ).toBe(200);
  const [role] = await t.db.insert(schema.orgRoles).values({ orgId, name: "Editors" }).returning();
  if (!role) throw new Error("Missing role");
  await t.db.insert(schema.organizationMemberRoles).values({ orgId, userId: actor, roleId: role.id });
  const result = (await claim()).data.approval;
  expect(result).toMatchObject({
    operation_id,
    post_id: source.id,
    source_message_id: source.id,
    channel_id: dm.channelId,
  });
  expect(result.role_ids).toContain(role.id);
});
test("T3 OAuth selects only the approved family at redemption and preserves the old link on failure", async () => {
  const { orgId, agentId, b, channelId } = await setup();
  const owner = ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
  await t.db.insert(schema.t3Bindings).values({
    orgId,
    agentId,
    owner,
    origin: "https://t3.example.com",
    projectId: "project",
    threadId: "target",
    allowedUsers: [owner],
    allowedChannels: [channelId],
    state: "running",
    expires: new Date(Date.now() + 120000),
    credential: { ciphertext: "fixture", wrappedDataKey: "fixture", kekId: "fixture" },
  });
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const reg = await registerClient(t, { client_name: "ChatGPT", redirect_uris: [redirectUri] });
  const client_id = ((await reg.json()) as { client_id: string }).client_id;
  async function prepare(mode: "allow" | "deny" | "stale" | "ordinary" = "allow") {
    const { verifier, challenge } = pkce();
    const { location } = await authorize(t, {
      client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s",
      resource: ORIGIN + "/mcp",
    });
    const path = "/api/app/authorize/" + requestIdOf(location);
    const view = (await (await b(path)).json()) as {
      workspaces: { externalAgents?: { id: string; t3Bridge?: string }[] }[];
    };
    const choice = view.workspaces.flatMap((w) => w.externalAgents ?? []).find((a) => a.id === agentId)?.t3Bridge;
    expect(choice).toHaveLength(64);
    const response =
      mode === "deny"
        ? await b(path, { json: { decision: "deny" } })
        : await b(path + "/agent", {
            json: {
              orgId,
              agentId,
              access: "write",
              t3Bridge: mode === "ordinary" ? undefined : mode === "stale" ? "0".repeat(64) : choice,
            },
          });
    if (mode === "stale") {
      expect(response.status).toBe(403);
      return "";
    }
    expect(response.status).toBe(200);
    const params = new URL(((await response.json()) as { redirectTo: string }).redirectTo).searchParams;
    if (mode === "deny") {
      expect(params.get("error")).toBe("access_denied");
      return "";
    }
    return async (bad = false) =>
      (
        await token(t, {
          grant_type: "authorization_code",
          client_id,
          redirect_uri: redirectUri,
          code: params.get("code") ?? "",
          code_verifier: bad ? "x".repeat(50) : verifier,
        })
      ).json;
  }
  const allow = async (mode: "allow" | "ordinary" = "allow") => {
    const redeem = await prepare(mode);
    if (!redeem) throw Error("Missing code");
    return redeem;
  };
  const usable = async (access: unknown) =>
    (await call(String(access), "get_identity")).data.capabilities.invocation_context;
  const first = await (await allow())();
  expect(await usable(first.access_token)).toBe(true);
  const rotated = await token(t, {
    grant_type: "refresh_token",
    refresh_token: String(first.refresh_token),
    client_id,
  });
  const old = rotated.json.access_token;
  expect(await usable(old)).toBe(true);
  await prepare("deny");
  await prepare("stale");
  expect((await (await allow())(true)).error).toBe("invalid_grant");
  expect(await usable((await (await allow("ordinary"))()).access_token)).toBe(false);
  expect(await usable(old)).toBe(true);
  const a = await allow(),
    c = await allow();
  const winner = await a();
  expect((await c()).error).toBe("invalid_grant");
  expect(await usable(winner.access_token)).toBe(true);
  expect(await usable(old)).toBe(false);
  const pending = await allow();
  await t.db
    .update(schema.t3Bindings)
    .set({ generation: crypto.randomUUID() })
    .where(eq(schema.t3Bindings.agentId, agentId));
  expect((await pending()).error).toBe("invalid_grant");
  expect(await usable(winner.access_token)).toBe(false);
  const replacement = await (await allow())();
  expect(await usable(replacement.access_token)).toBe(true);
  const revoked = await t.app.request("/api/oauth/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: String(replacement.refresh_token) }).toString(),
  });
  expect(revoked.status).toBe(200);
  expect((await mcp(t, String(replacement.access_token), { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(
    401,
  );
  expect(await usable(old)).toBe(false);
}, 30000);

test("a provider sees only explicitly released, compatible skills on its own active request", async () => {
  const { b, post, orgId, made, agentId } = await setup();
  const path = "/api/app/organizations/" + orgId + "/configuration-sources";
  const { id } = (await (await b(path, { json: { name: "Team", scope: "workspace" } })).json()) as { id: string };
  const { token } = (await (
    await b(path + "/" + id + "/credentials", { json: { scopes: ["plan", "sync", "skills:sync"] } })
  ).json()) as { token: string };
  const api = "/api/v1/configuration-sources/" + id;
  const headers = { authorization: "Bearer " + token, "Idempotency-Key": "test-call" };
  const bytes = Buffer.from(
    JSON.stringify({
      files: [
        { path: "SKILL.md", content: "---\nname: reports\ndescription: Reports.\n---\n\nWrite briefly." },
        { path: "reference.md", content: "A private glossary." },
      ],
    }),
  );
  const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const plan = await b(api + "/plan", {
    headers,
    json: {
      schemaVersion: "1.0",
      mode: "delta",
      baseRevision: 0,
      revision: "test",
      resources: [
        { id: "shared", kind: "skill", digest, name: "released" },
        { id: "not-granted", kind: "skill", digest, name: "hidden" },
        { id: "local", kind: "skill", name: "local", digest, execution: "local" },
      ],
    },
  });
  expect(plan.status).toBe(200);
  const { planId, manifestDigest } = (await plan.json()) as { planId: string; manifestDigest: string };
  expect(
    (await b(api + "/uploads", { headers, json: { planId, digest, content: bytes.toString("base64") } })).status,
  ).toBe(200);
  expect((await b(api + "/apply", { headers, json: { planId, manifestDigest, baseRevision: 0 } })).status).toBe(200);
  const source = path + "/" + id;
  const { items } = (await (await b(source + "/resources")).json()) as { items: { id: string; resourceId: string }[] };
  const overrides = Object.fromEntries(
    items.map((r) => [r.resourceId, { mode: "allow", external: r.id !== "not-granted" }]),
  );
  const save = await b(source + "/agents/" + agentId, {
    method: "PUT",
    json: { baseRevision: 1, preferences: { overrides } },
  });
  expect(save.status).toBe(200);
  await post("@grok write the weekly brief");
  await t.drain();
  const { wake_id } = (await call(made.token, "read_inbox")).data.wakes[0];
  const invoke = (name: string, extra: Record<string, unknown> = {}) => call(made.token, name, { wake_id, ...extra });
  const list = await invoke("list_skills");
  expect(list.data.skills).toEqual([{ name: "released", description: "Reports.", version: 1 }]);
  expect((await invoke("read_skill", { name: "released" })).data.text).toContain("Write briefly.");
  expect((await invoke("read_skill", { name: "hidden" })).isError).toBe(true);
  expect((await invoke("read_skill_file", { name: "released", path: "reference.md" })).data.text).toBe(
    "A private glossary.",
  );
  expect((await invoke("list_skills", { wake_id: crypto.randomUUID() })).isError).toBe(true);
  await t.db
    .update(schema.externalAgentWakes)
    .set({ cancelledAt: new Date() })
    .where(eq(schema.externalAgentWakes.id, wake_id));
  expect((await invoke("read_skill", { name: "released" })).isError).toBe(true);
}, 30000);
