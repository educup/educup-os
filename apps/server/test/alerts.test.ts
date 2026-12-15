import { afterEach, beforeEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { callTool } from "./ai-apps";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ resolveHost: async () => ["93.184.215.14"] });
});
afterEach(() => t.close());

type Row = { id: string; body: string; meta: { forum: Record<string, unknown>; alert: Record<string, unknown> } };

async function setup() {
  const b = browser(t);
  const { user } = (await (await signUp(b, "owner@example.com")).json()) as { user: { id: string } };
  const { channelId, orgId, agentId } = await seedOrg(b);
  const org = `/api/app/organizations/${orgId}`;
  const forum = `${org}/channels/${channelId}/forum`;
  const rules = (json: unknown, who = b) =>
    who(`${org}/channels/${channelId}/alerts/settings`, { method: "PUT", json });
  const rows = async () => ((await (await b(`${forum}/posts`)).json()) as { messages: Row[] }).messages;
  const app = (await (
    await b(`${org}/integration-apps`, {
      json: { name: "Monitor", color: "teal", channels: [{ channelId, canPost: true }] },
    })
  ).json()) as { token: string };
  const send = (key: string, json: unknown, channel = channelId) =>
    t.app.request(`/api/v1/channels/${channel}/alerts/${key}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${app.token}`, "content-type": "application/json" },
      body: JSON.stringify(json),
    });
  const alertNotices = () =>
    t.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.orgId, orgId), eq(schema.notifications.kind, "alert")));
  const threadOf = (id: string) => t.db.select().from(schema.messages).where(eq(schema.messages.threadId, id));
  return {
    b,
    user,
    channelId,
    orgId,
    agentId,
    org,
    forum,
    rules,
    rows,
    send,
    alertNotices,
    threadOf,
    token: app.token,
  };
}

const db = {
  title: "RDS CPU high",
  content: "CPU above 90% for 5 minutes",
  severity: "critical",
  source: "cloudwatch",
};

test("an alerts channel keeps one row per key: events, repeats in place, resolve and reopen, retries and no routing", async () => {
  const { b, user, channelId, org, forum, rows, send, threadOf } = await setup();
  // Not an alerts channel yet: no alert lands.
  expect((await send("db-cpu", { ...db, status: "firing" })).status).toBe(404);
  expect((await b(`${forum}/settings`, { method: "PUT", json: { layout: "alerts" } })).status).toBe(200);
  const listed = (await (await b(`${org}/channels`)).json()) as
    | { id: string; layout: string }[]
    | { channels: { id: string; layout: string }[] };
  const channels = Array.isArray(listed) ? listed : listed.channels;
  expect(channels.find((c) => c.id === channelId)?.layout).toBe("alerts");

  const sale = { title: "New sale", content: "Order 1001 paid", source: "stripe" };
  expect(await (await send("sale-1001", sale)).json()).toMatchObject({ status: "event", count: 1, resolved: false });
  expect(await (await send("sale-1001", sale)).json()).toMatchObject({ status: "event", count: 2 });

  const first = (await (await send("db-cpu", { ...db, status: "firing" })).json()) as { alert_id: string };
  expect(first).toMatchObject({ channel_id: channelId, status: "firing", count: 1 });
  const id = first.alert_id;
  expect(await (await send("db-cpu", { ...db, status: "firing", content: "CPU 95%" })).json()).toMatchObject({
    alert_id: id,
    count: 2,
  });
  // A repeat updates in place: no thread line, the content is the latest.
  expect(await threadOf(id)).toHaveLength(0);
  let row = (await rows()).find((r) => r.id === id);
  expect(row).toMatchObject({ body: "CPU 95%", meta: { alert: { count: 2, state: "firing", severity: "critical" } } });
  expect(row?.meta.alert.history).toHaveLength(1);

  expect(await (await send("db-cpu", { ...db, status: "resolved" })).json()).toMatchObject({ resolved: true });
  expect(await (await send("db-cpu", { ...db, status: "firing" })).json()).toMatchObject({
    status: "firing",
    count: 3,
  });
  row = (await rows()).find((r) => r.id === id);
  expect(((row?.meta.alert.history ?? []) as { event: string }[]).map((h) => h.event)).toEqual([
    "fired",
    "resolved",
    "reopened",
  ]);
  expect(row?.meta.forum.status).toBe("open");

  // Resolving an unknown key is no error and changes nothing.
  const unknown = await send("never-fired", { ...db, status: "resolved" });
  expect(unknown.status).toBe(200);
  expect(await unknown.json()).toEqual({
    alert_id: null,
    channel_id: channelId,
    status: null,
    count: 0,
    resolved: false,
  });

  // A retry (same body and occurred_at) changes nothing; a new occurrence counts.
  const at = { ...db, status: "firing", occurred_at: "2026-12-14T10:00:00Z" };
  const counted = ((await (await send("db-cpu", at)).json()) as { count: number }).count;
  expect(((await (await send("db-cpu", at)).json()) as { count: number }).count).toBe(counted);
  expect(
    ((await (await send("db-cpu", { ...at, occurred_at: "2026-12-14T10:05:00Z" })).json()) as { count: number }).count,
  ).toBe(counted + 1);
  expect((await send("db-cpu", { ...db, external_url: "http://example.com" })).status).toBe(400);
  expect((await send("db-cpu", { ...db, severity: "panic" })).status).toBe(400);

  // People comment in an alert's thread, never at the top level; forum triage keeps working.
  const chat = `${org}/channels/${channelId}/messages`;
  expect((await b(chat, { json: { body: "Looking" } })).status).toBe(400);
  expect((await b(chat, { json: { body: "Looking", threadId: id } })).status).toBe(201);
  const triaged = await b(`${forum}/posts/${id}`, {
    method: "PATCH",
    json: { status: "in_progress", assigneeId: user.id, pinned: true },
  });
  expect(await triaged.json()).toMatchObject({ meta: { forum: { status: "in_progress", pinned: true } } });
  // A repeat keeps the triage.
  await send("db-cpu", { ...db, status: "firing", content: "Again" });
  expect((await rows()).find((r) => r.id === id)?.meta.forum).toMatchObject({ status: "in_progress", pinned: true });

  // Nothing here woke an agent, though @dev is in the channel.
  await t.drain();
  expect(await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, channelId))).toHaveLength(0);
});

test("push rules notify the channel's people they name, once per transition, a repeat at most every 30 minutes", async () => {
  const { b, user, orgId, channelId, org, rules, send, alertNotices } = await setup();
  await b(`/api/app/organizations/${orgId}/channels/${channelId}/forum/settings`, {
    method: "PUT",
    json: { layout: "alerts" },
  });
  const member = await joinByInvitation(t, b, orgId, "oncall@example.com");
  const me = (await (await member("/api/auth/get-session")).json()) as { user: { id: string } };
  await member(`${org}/channels/${channelId}/join`, { json: {} });
  const notifyRule = (id: string, events: string[], extra: Record<string, unknown> = {}) => ({
    id,
    name: id,
    conditions: { events, severities: ["critical"], sources: ["CloudWatch"] },
    action: { type: "notify", userIds: [me.user.id], roleIds: [] },
    ...extra,
  });
  // Only managers set rules; a target outside the channel is refused.
  expect((await rules({ rules: [notifyRule("a", ["fired"])] }, member)).status).toBe(403);
  expect(
    (
      await rules({
        rules: [{ ...notifyRule("a", ["fired"]), action: { type: "notify", userIds: ["nobody"], roleIds: [] } }],
      })
    ).status,
  ).toBe(400);
  // A new rule is off until enabled.
  const saved = (await (await rules({ rules: [notifyRule("a", ["fired"])] })).json()) as {
    rules: { enabled: boolean }[];
  };
  expect(saved.rules[0]?.enabled).toBe(false);
  await send("off", { ...db, status: "firing" });
  await t.drain();
  expect(await alertNotices()).toHaveLength(0);

  await rules({
    rules: [
      notifyRule("fired", ["fired", "reopened"], { enabled: true }),
      notifyRule("again", ["repeated"], { enabled: true }),
    ],
  });
  // The member muted the channel: a rule naming them still reaches them.
  await member(`${org}/channels/${channelId}/mute`, { method: "PUT" });
  await send("db", { ...db, status: "firing" });
  await send("db", { ...db, status: "firing" });
  await send("db", { ...db, status: "firing" });
  // Another source or severity matches nothing.
  await send("other", { ...db, status: "firing", source: "stripe" });
  await send("db", { ...db, status: "resolved" });
  await send("db", { ...db, status: "firing" });
  await t.drain();
  const notices = await alertNotices();
  expect(notices.every((n) => n.userId === me.user.id)).toBe(true);
  expect(notices.map((n) => (n.latest as { statusTo: string }).statusTo).sort()).toEqual([
    "fired",
    "reopened",
    "repeated",
  ]);
  expect(notices.find((n) => (n.latest as { statusTo: string }).statusTo === "fired")?.source).toMatchObject({
    channelId,
    label: db.title,
  });
  expect(notices.some((n) => n.userId === user.id)).toBe(false);
});

test("agent rules need the channel switch and an enabled rule, assign one agent per alert and never route otherwise", async () => {
  const { b, orgId, channelId, agentId, org, rules, rows, send, threadOf } = await setup();
  await b(`/api/app/organizations/${orgId}/channels/${channelId}/forum/settings`, {
    method: "PUT",
    json: { layout: "alerts" },
  });
  const agentRule = (enabled: boolean, agent = agentId) => ({
    id: "look",
    name: "Look",
    enabled,
    conditions: { events: ["fired", "reopened"] },
    action: { type: "agent", agentId: agent },
  });
  // An agent outside the channel can't be chosen.
  expect((await rules({ rules: [agentRule(true, crypto.randomUUID())] })).status).toBe(403);
  expect(await (await rules({ rules: [agentRule(true)] })).json()).toMatchObject({ agentRules: false });
  const quiet = (await (await send("a", { ...db, status: "firing" })).json()) as { alert_id: string };
  expect(await threadOf(quiet.alert_id)).toHaveLength(0);

  await rules({ agentRules: true, rules: [agentRule(false)] });
  const disabled = (await (await send("b", { ...db, status: "firing" })).json()) as { alert_id: string };
  expect(await threadOf(disabled.alert_id)).toHaveLength(0);

  await rules({ rules: [agentRule(true)] });
  const asked = (await (await send("c", { ...db, status: "firing" })).json()) as { alert_id: string };
  const lines = await threadOf(asked.alert_id);
  expect(lines).toHaveLength(1);
  expect(lines[0]?.meta).toMatchObject({ alertAutomation: true });
  expect((await rows()).find((r) => r.id === asked.alert_id)?.meta.alert.agentId).toBe(agentId);
  const runs = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, channelId));
  expect(runs.map((r) => [r.agentId, r.threadRootId])).toEqual([[agentId, asked.alert_id]]);
  // One agent per alert: a reopen asks nobody again.
  await send("c", { ...db, status: "resolved" });
  await send("c", { ...db, status: "firing" });
  expect(await threadOf(asked.alert_id)).toHaveLength(1);
  const view = (await (await b(`${org}/channels/${channelId}/alerts/settings`)).json()) as { rules: unknown[] };
  expect(view.rules).toHaveLength(1);
});

test("the app's upsert_alert tool shares the API's semantics", async () => {
  const { b, channelId, forum, token, rows } = await setup();
  await b(`${forum}/settings`, { method: "PUT", json: { layout: "alerts" } });
  const call = (args: Record<string, unknown>) =>
    callTool(t, token, "upsert_alert", { channel_id: channelId, key: "deploy", title: "Deploy failed", ...args });
  const fired = await call({ content: "Build 42 failed", status: "firing", severity: "warning" });
  expect(fired.isError).toBeFalsy();
  expect(fired.structuredContent).toMatchObject({ status: "firing", count: 1 });
  expect((await call({ content: "Build 42 failed", external_url: "ftp://example.com" })).isError).toBe(true);
  expect((await call({ content: "Fixed", status: "resolved" })).structuredContent).toMatchObject({ resolved: true });
  expect((await rows())[0]?.meta.alert).toMatchObject({ severity: "info", state: "resolved" });
});

test("auto-resolution applies only to new informational events and preserves incident lifecycle", async () => {
  const { b, forum, send, rules } = await setup();
  await b(`${forum}/settings`, { method: "PUT", json: { layout: "alerts" } });
  const sale = { title: "New sale", content: "Order paid" };
  expect(await (await rules({ autoResolveInfo: true })).json()).toMatchObject({ autoResolveInfo: true });
  expect(await (await send("sale", sale)).json()).toMatchObject({ status: "resolved", resolved: true });
  expect(await (await send("sale", sale)).json()).toMatchObject({ status: "resolved", count: 2 });
  expect(await (await send("sale", { ...sale, status: "firing" })).json()).toMatchObject({
    status: "firing",
    resolved: false,
  });
  expect(await (await send("incident", { ...sale, status: "firing" })).json()).toMatchObject({ resolved: false });
  expect(await (await send("db", db)).json()).toMatchObject({ resolved: false });
  await rules({ autoResolveInfo: false });
  expect(await (await send("another", sale)).json()).toMatchObject({ status: "event", resolved: false });
});
