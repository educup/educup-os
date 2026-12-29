import { expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { localWork } from "../src/support-desk/collaboration";
import { runSupportDraft } from "../src/support-desk/drafts";
import { currentCase } from "../src/support-desk/queue";
import { assignOwner } from "../src/support-desk/service";
import { health } from "../src/support-desk/sync";
import { supportFixture } from "./support-desk.fixture";

const reply = "Please check your receipt and let us know if you still need help.";
async function installed(service = false) {
  const x = await supportFixture(reply);
  const { f, deps, policy, actor, activate, sync, remote } = x;
  deps.gateway = f.gateway;
  Object.assign(policy.settings, { assistantId: f.agent.id, autoDraftFor: actor.userId, writes: false });
  if (service) {
    const [one, two] = policy.settings.mappings;
    if (!one || !two) throw Error();
    Object.assign(one, { deskRole: "supervisor", rights: deskRights });
    Object.assign(two, {
      deskRole: "operator",
      rights: operatorRights,
      grants: two.grants.filter((g) => g !== "bulk"),
      providerAdminId: null,
      useSharedSender: true,
    });
    Object.assign(policy.settings, {
      service: { automatic: true, first: 15, next: 30, resolution: 1440, capacity: 10 },
    });
  }
  await activate();
  await sync();
  await sync();
  let at = Math.floor(Date.now() / 1000);
  async function deliver(id = "101", topic = "conversation.user.replied") {
    const event = crypto.randomUUID();
    await x.webhook(id, event, topic);
    // Advance this receipt to the test tick. PostgreSQL's default due time can
    // still be ahead of an immediate worker tick in the same millisecond.
    const r = schema.supportReceipts;
    await f.db
      .update(r)
      .set({ dueAt: new Date(1) })
      .where(and(eq(r.orgId, actor.orgId), eq(r.connectionId, actor.connectionId), eq(r.eventId, event)));
    await sync();
  }
  async function inbound() {
    at += 2;
    const c = remote.conversations[0];
    if (!c) throw Error();
    c.updated_at = at;
    c.waiting_since = at;
    c.statistics.last_contact_reply_at = at;
    remote.parts.push({
      id: String(at),
      created_at: at,
      part_type: "comment",
      body: "Where is the receipt?",
      author: { type: "user", id: "42" },
    });
    remote.parts.push({
      id: "8",
      created_at: at,
      part_type: "note",
      body: "Internal evidence",
      author: { type: "admin", id: "5" },
    });
    await deliver();
    return { ...actor, ...(await currentCase(deps, actor, "101")) };
  }
  async function refresh() {
    const c = remote.conversations[0];
    if (!c) throw Error();
    c.updated_at = ++at;
    c.tags.tags.push({ id: String(at), name: "Reviewed" });
    await deliver();
    return { ...actor, ...(await currentCase(deps, actor, "101")) };
  }
  async function opening() {
    const c = remote.conversations[0];
    if (!c) throw Error();
    at += 2;
    Object.assign(c, {
      created_at: at,
      updated_at: at,
      waiting_since: at + 1,
      admin_assignee_id: 0,
      ai_agent_participated: false,
      ai_agent: null,
      statistics: { count_conversation_parts: 0 },
    });
    await deliver();
    return { c, tick: (seconds: number) => runSupportDraft(deps, new Date((c.created_at + seconds) * 1000)) };
  }
  return { ...x, inbound, refresh, deliver, opening };
}

function notice(at: number) {
  return {
    id: String(at + 200),
    created_at: at + 1,
    part_type: "comment",
    body: "Our team will be with you shortly.",
    author: { type: "bot", id: "17" },
  };
}

test("assigning and transferring a case keep pending and ready drafts without another charge", async () => {
  const { deps, actor, second, close, remote, inbound, f } = await installed(true);
  try {
    const key = await inbound();
    const assigned = { ...actor, ...(await assignOwner(deps, key, { userId: actor.userId })) };
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, assigned)).suggestion?.text).toBe(reply);
    const moved = await assignOwner(deps, assigned, { userId: second.userId });
    expect((await localWork(deps, { ...second, ...moved })).suggestion?.text).toBe(reply);
    expect(await runSupportDraft(deps)).toBe(false);
    expect(f.provider.calls).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("a new conversation waits for routing and keeps its workflow notice in the draft context", async () => {
  const { opening, refresh, f, remote, deps, close } = await installed();
  try {
    const { c, tick } = await opening();
    expect(await tick(0)).toBe(false);
    remote.parts.push(notice(c.created_at));
    await refresh();
    c.admin_assignee_id = 5;
    const latest = await refresh();
    expect(await tick(179)).toBe(false);
    expect(f.provider.calls).toHaveLength(0);
    expect((await Promise.all([tick(180), tick(180)])).filter(Boolean)).toHaveLength(1);
    const messages = JSON.stringify(f.provider.calls[0]?.request.messages);
    expect(messages).toContain("Help with my order");
    expect(messages).toContain("Our team will be with you shortly.");
    expect((await localWork(deps, latest)).suggestion?.text).toBe(reply);
    const tagged = await refresh();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, tagged)).suggestion?.text).toBe(reply);
    Object.assign(c, { waiting_since: null });
    const answered = await refresh();
    expect(await tick(190)).toBe(true);
    expect((await localWork(deps, answered)).suggestion).toBeNull();
    expect(f.provider.calls).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("staff, AI answers and ambiguous waiting states cannot masquerade as a workflow notice", async () => {
  const { inbound, refresh, f, remote, deps, close } = await installed();
  try {
    const c = remote.conversations[0];
    if (!c) throw Error();
    for (const kind of ["staff", "fin", "unknown", "resolved", "flagged", "not waiting", "redacted", "unattributed"]) {
      remote.parts.length = 0;
      Object.assign(c, { ai_agent_participated: false, ai_agent: null });
      await inbound();
      const bot = notice(c.updated_at);
      if (kind === "staff") remote.parts.push({ ...bot, id: "22", author: { type: "admin", id: "5" } });
      if (kind === "fin") c.ai_agent_participated = true;
      if (kind === "unknown") Object.assign(c, { ai_agent_participated: undefined });
      if (kind === "resolved") c.ai_agent = { resolution_state: "resolved" };
      if (kind === "flagged") Object.assign(bot.author, { from_ai_agent: true });
      if (kind === "not waiting") Object.assign(c, { waiting_since: null });
      if (kind === "redacted") Object.assign(bot, { redacted: true });
      if (kind === "unattributed") Object.assign(bot.author, { id: undefined });
      remote.parts.push(bot);
      const changed = await refresh();
      expect(await runSupportDraft(deps)).toBe(true);
      expect((await localWork(deps, changed)).suggestion).toBeNull();
      expect(f.provider.calls).toHaveLength(0);
    }
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("a newer customer message during the opening delay supersedes the unpaid job", async () => {
  const { opening, inbound, f, remote, deps, close } = await installed();
  try {
    const { c, tick } = await opening();
    remote.parts.push(notice(c.created_at));
    const next = await inbound();
    expect(await tick(60)).toBe(false);
    expect(await tick(180)).toBe(true);
    expect(await tick(181)).toBe(true);
    expect(await tick(182)).toBe(false);
    expect((await localWork(deps, next)).suggestion?.text).toBe(reply);
    expect(f.provider.calls).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("one live inbound event yields one reviewable suggestion, independent of operator drafts, without a provider action", async () => {
  const { inbound, remote, f, actor, second, outsider, deps, close, deliver, activate, policy } = await installed();
  try {
    expect(await runSupportDraft(deps)).toBe(false);
    const s = await inbound();
    await deliver();
    // PostgreSQL's default now() can be more precise than a JavaScript Date.
    const work = schema.supportWork;
    await f.db
      .update(work)
      .set({ createdAt: sql`date_trunc('milliseconds', ${work.createdAt}) + interval '123 microseconds'` })
      .where(eq(work.kind, "suggestion"));
    expect((await Promise.all([runSupportDraft(deps), runSupportDraft(deps)])).filter(Boolean)).toHaveLength(1);
    expect(await runSupportDraft(deps)).toBe(false);
    expect(f.provider.calls).toHaveLength(1);
    const request = f.provider.calls[0]?.request;
    expect(JSON.stringify(request?.messages)).toContain("Where is the receipt?");
    expect(JSON.stringify(request?.messages)).not.toContain("Internal evidence");
    expect(request?.tools).toBeUndefined();
    const other = { ...s, userId: second.userId };
    expect((await localWork(deps, s)).suggestion?.text).toBe(reply);
    expect((await localWork(deps, other)).suggestion?.text).toBe(reply);
    expect((await localWork(deps, other)).own).toHaveLength(0);
    await expect(localWork(deps, { ...s, userId: outsider.userId })).rejects.toThrow();
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 1, ready: 1, limited: false });
    const next = await inbound();
    expect((await localWork(deps, next)).suggestion).toBeNull();
    expect((await health(deps, actor)).drafts.ready).toBe(0);
    await expect(localWork(deps, s)).rejects.toThrow();
    Object.assign(policy.settings, { autoDraftFor: null });
    await activate();
    expect(await runSupportDraft(deps)).toBe(false);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("tag updates before and after drafting retain one verified reply without another model call", async () => {
  const { inbound, refresh, f, deps, actor, remote, close } = await installed();
  try {
    const first = await inbound();
    const edited = await refresh();
    expect(edited.version).toBeGreaterThan(first.version);
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, edited)).suggestion?.text).toBe(reply);
    const original = (await health(deps, actor)).drafts;
    expect(original).toMatchObject({ today: 1, ready: 1 });
    await refresh();
    const latest = await refresh();
    expect((await localWork(deps, latest)).suggestion).toBeNull();
    expect((await health(deps, actor)).drafts.ready).toBe(0);
    await expect(localWork(deps, edited)).rejects.toThrow();
    expect((await Promise.all([runSupportDraft(deps), runSupportDraft(deps)])).filter(Boolean)).toHaveLength(1);
    expect((await localWork(deps, latest)).suggestion?.text).toBe(reply);
    expect((await health(deps, actor)).drafts).toEqual(original);
    expect(f.provider.calls).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("a tag arriving while the model runs requires a fresh read before anyone sees the answer", async () => {
  const { inbound, refresh, f, deps, actor, remote, close } = await installed();
  try {
    let current = await inbound();
    deps.gateway = {
      async stream(request) {
        const answer = await f.gateway.stream(request);
        current = await refresh();
        return answer;
      },
    };
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, current)).suggestion).toBeNull();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, current)).suggestion?.text).toBe(reply);
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 1, ready: 1, failed: 0 });
    expect(f.provider.calls).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("same-second edits, changed participants, redactions and replies invalidate paid suggestions", async () => {
  const { inbound, refresh, f, deps, actor, remote, close } = await installed();
  try {
    const c = remote.conversations[0];
    if (!c) throw Error();
    for (const change of ["edit", "participant", "redact", "agent", "message"]) {
      const original = await inbound();
      expect(await runSupportDraft(deps)).toBe(true);
      expect((await localWork(deps, original)).suggestion?.text).toBe(reply);
      const p = remote.parts.at(-2);
      if (!p) throw Error();
      if (change === "edit") p.body = "The receipt is for another order";
      if (change === "participant") c.contacts = { contacts: [{ id: "83" }] };
      if (change === "redact") p.redacted = true;
      if (change === "agent") remote.parts.push({ ...p, id: "31", author: { type: "admin", id: "5" } });
      if (change === "message") remote.parts.push({ ...p, id: "32" });
      const latest = await refresh();
      expect(await runSupportDraft(deps)).toBe(true);
      expect((await localWork(deps, latest)).suggestion).toBeNull();
      await refresh();
      expect(await runSupportDraft(deps)).toBe(false);
    }
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 5, ready: 0 });
    expect(f.provider.calls).toHaveLength(5);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("a late model response cannot complete a replacement claim for the same message", async () => {
  const { inbound, f, deps, close } = await installed();
  try {
    const s = await inbound();
    const work = schema.supportWork;
    const replacement = { state: "started", claim: crypto.randomUUID() };
    deps.gateway = {
      async stream(request) {
        const response = await f.gateway.stream(request);
        await f.db.update(work).set({ data: replacement }).where(eq(work.kind, "suggestion"));
        return response;
      },
    };
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, s)).suggestion).toBeNull();
    const [row] = await f.db.select({ data: work.data }).from(work).where(eq(work.kind, "suggestion"));
    expect(row?.data).toEqual(replacement);
  } finally {
    await close();
  }
});
test("an eligible shared ticket can keep its suggestion only while its history stays shared", async () => {
  const { f, deps, actor, remote, deliver, close } = await installed();
  try {
    const ticket = remote.tickets.find((t) => t.category === "Customer");
    if (!ticket) throw Error();
    const inbound = Math.floor(Date.now() / 1000) + 2;
    const message = {
      id: "entry",
      created_at: inbound,
      part_type: "comment",
      body: "Is my order on the way?",
      author: { type: "user", id: "42" },
    };
    Object.assign(ticket, { updated_at: inbound, is_shared: true, ticket_parts: { ticket_parts: [message] } });
    const refresh = async () => {
      ticket.updated_at++;
      await deliver(ticket.id, "ticket.updated");
      return { ...actor, ...(await currentCase(deps, actor, `ticket:${ticket.id}`)) };
    };
    const first = await refresh();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, first)).suggestion?.text).toBe(reply);
    const next = await refresh();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, next)).suggestion?.text).toBe(reply);
    const latest = await refresh();
    Object.assign(ticket, { is_shared: false });
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, latest)).suggestion).toBeNull();
    expect(f.provider.calls).toHaveLength(1);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("an unpaid read can catch up, but closing and reopening cannot revive the old answer", async () => {
  const { inbound, refresh, f, deps, actor, remote, close } = await installed();
  try {
    const initial = await inbound();
    const c = remote.conversations[0];
    if (!c) throw Error();
    c.updated_at++;
    expect(await runSupportDraft(deps)).toBe(true);
    expect(f.provider.calls).toHaveLength(0);
    const current = { ...actor, ...(await currentCase(deps, actor, "101")) };
    expect(current.version).toBeGreaterThan(initial.version);
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, current)).suggestion?.text).toBe(reply);
    c.state = "closed";
    await refresh();
    c.state = "open";
    const reopened = await refresh();
    expect(await runSupportDraft(deps)).toBe(false);
    expect((await localWork(deps, reopened)).suggestion).toBeNull();
    expect(f.provider.calls).toHaveLength(1);
  } finally {
    await close();
  }
});
test("a changed case never replays an uncertain model request or revalidates a suspended assistant", async () => {
  const { inbound, refresh, f, deps, actor, close } = await installed();
  try {
    await inbound();
    deps.gateway = {
      async stream(request) {
        await f.gateway.stream(request);
        await refresh();
        throw Error("Lost response");
      },
    };
    expect(await runSupportDraft(deps)).toBe(true);
    await refresh();
    expect(await runSupportDraft(deps)).toBe(false);
    deps.gateway = f.gateway;
    await inbound();
    expect(await runSupportDraft(deps)).toBe(true);
    const current = await refresh();
    await f.db.update(schema.agents).set({ operatorHoldAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
    expect(await runSupportDraft(deps)).toBe(true);
    await f.db.update(schema.agents).set({ operatorHoldAt: null }).where(eq(schema.agents.id, f.agent.id));
    expect((await localWork(deps, current)).suggestion).toBeNull();
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 2, ready: 0, failed: 1 });
    expect(f.provider.calls).toHaveLength(2);
  } finally {
    await close();
  }
});
test("the daily and monthly workspace caps survive a new policy and block calls before the model sees data", async () => {
  const { actor, f, deps, close, inbound, activate, policy, second } = await installed();
  try {
    const meter = schema.supportDraftUsage;
    await f.db
      .insert(meter)
      .values({ orgId: actor.orgId, day: new Date().toISOString().slice(0, 10), calls: 60, nanoUsd: 1000 });
    const s = await inbound();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, s)).suggestion).toBeNull();
    expect((await health(deps, actor)).drafts).toMatchObject({ limited: true, warning: true });
    await f.db.update(meter).set({ calls: 1, nanoUsd: 4_999_000_000 }).where(eq(meter.orgId, actor.orgId));
    await activate();
    await inbound();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await health(deps, actor)).drafts.limited).toBe(true);
    expect(f.provider.calls).toHaveLength(0);
    Object.assign(policy.settings, { autoDraftFor: second.userId });
    await expect(activate()).rejects.toThrow();
  } finally {
    await close();
  }
});
test("a higher daily threshold shares existing usage and still enforces the monthly reserve", async () => {
  const { actor, f, deps, close, inbound, refresh, activate, policy } = await installed();
  try {
    const meter = schema.supportDraftUsage;
    const day = new Date().toISOString().slice(0, 10);
    await f.db.insert(meter).values({ orgId: actor.orgId, day, calls: 60, nanoUsd: 1000 });
    expect((await health(deps, actor)).drafts).toMatchObject({ daily: 60, limited: true });
    await inbound();
    expect(await runSupportDraft(deps)).toBe(true);
    expect(f.provider.calls).toHaveLength(0);
    Object.assign(policy.settings, { draftDailyLimit: 301 });
    await expect(activate()).rejects.toThrow();
    Object.assign(policy.settings, { draftDailyLimit: 300 });
    await activate();
    await refresh();
    expect(await runSupportDraft(deps)).toBe(false);
    expect((await health(deps, actor)).drafts).toMatchObject({
      daily: 300,
      today: 60,
      monthlyCents: 500,
      limited: false,
      warning: false,
    });
    await inbound();
    expect(await runSupportDraft(deps)).toBe(true);
    expect(f.provider.calls).toHaveLength(1);
    await f.db.update(meter).set({ calls: 299 }).where(eq(meter.orgId, actor.orgId));
    expect((await health(deps, actor)).drafts).toMatchObject({ limited: false, warning: true });
    await inbound();
    await Promise.all([runSupportDraft(deps), runSupportDraft(deps)]);
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 300, limited: true });
    await inbound();
    await runSupportDraft(deps);
    expect(f.provider.calls).toHaveLength(2);
    await f.db.update(meter).set({ calls: 65, nanoUsd: 4_975_000_001 }).where(eq(meter.orgId, actor.orgId));
    await inbound();
    await runSupportDraft(deps);
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 65, daily: 300, limited: true });
    expect(f.provider.calls).toHaveLength(2);
  } finally {
    await close();
  }
});

test("enabling replies and raising the cap rechecks paid suggestions without resurrecting revoked context", async () => {
  const { actor, f, deps, remote, close, inbound, refresh, activate, policy } = await installed();
  try {
    for (const m of policy.settings.mappings)
      m.grants = m.grants.filter((g) => g !== "triage" && g !== "note" && g !== "reply");
    await activate();
    const s = await inbound();
    await runSupportDraft(deps);
    expect((await localWork(deps, s)).suggestion?.text).toBe(reply);
    for (const m of policy.settings.mappings) m.grants.push("reply", "note", "triage");
    Object.assign(policy.settings, { writes: true, conversationActionsOnly: true, draftDailyLimit: 300 });
    await activate();
    expect((await localWork(deps, s)).suggestion).toBeNull();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, s)).suggestion?.text).toBe(reply);
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 1, daily: 300, ready: 1 });
    // The message predates the latest save. Only the existing job can follow a later tag.
    const installs = schema.supportInstallations;
    await f.db
      .update(installs)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(installs.orgId, actor.orgId));
    const tagged = await refresh();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, tagged)).suggestion?.text).toBe(reply);
    Object.assign(policy.settings, { draftDailyLimit: 60 });
    await activate();
    const p = remote.parts[0];
    if (!p) throw Error();
    p.body = "Different request";
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, tagged)).suggestion).toBeNull();
    expect(f.provider.calls).toHaveLength(1);
    const latest = await inbound();
    await runSupportDraft(deps);
    expect((await localWork(deps, latest)).suggestion?.text).toBe(reply);
    policy.settings.mappings.pop();
    await activate();
    expect(await runSupportDraft(deps)).toBe(false);
    expect((await localWork(deps, latest)).suggestion).toBeNull();
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("a policy save during a paid call rejects its result and a repeated event cannot pay again", async () => {
  const { f, deps, close, inbound, refresh, activate, policy, actor } = await installed();
  try {
    await inbound();
    deps.gateway = {
      async stream(request) {
        const answer = await f.gateway.stream(request);
        Object.assign(policy.settings, { draftDailyLimit: 300 });
        await activate();
        return answer;
      },
    };
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await health(deps, actor)).drafts).toMatchObject({ daily: 300, ready: 0, today: 1 });
    const tagged = await refresh();
    expect(await runSupportDraft(deps)).toBe(false);
    expect((await localWork(deps, tagged)).suggestion).toBeNull();
    expect(f.provider.calls).toHaveLength(1);
  } finally {
    await close();
  }
});

test("holds, redactions and a model over the call limit never expose an automatic draft", async () => {
  const { actor, f, deps, remote, close, inbound } = await installed();
  try {
    const s = await inbound();
    await f.db.update(schema.agents).set({ operatorHoldAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, s)).suggestion).toBeNull();
    await f.db.update(schema.agents).set({ operatorHoldAt: null }).where(eq(schema.agents.id, f.agent.id));
    await inbound();
    for (const p of remote.parts) p.redacted = true;
    expect(await runSupportDraft(deps)).toBe(true);
    remote.parts.length = 0;
    await inbound();
    const part = remote.parts[0];
    if (!part) throw Error();
    part.body = "🗓".repeat(3000);
    expect(await runSupportDraft(deps)).toBe(true);
    expect(f.provider.calls).toHaveLength(0);
    expect(remote.writes).toHaveLength(0);
    expect((await health(deps, actor)).drafts.failed).toBe(1);
  } finally {
    await close();
  }
});

test("progressive adoption of profiles, office hours and escalation channels retains reviewed content without spending again", async () => {
  const { actor, f, deps, close, inbound, activate, policy } = await installed();
  try {
    const s = await inbound();
    await runSupportDraft(deps);
    expect((await localWork(deps, s)).suggestion?.text).toBe(reply);
    const [one, two] = policy.settings.mappings;
    if (!one || !two) throw Error();
    Object.assign(one, { deskRole: "supervisor", rights: deskRights });
    Object.assign(two, { deskRole: "operator", rights: [], grants: two.grants.filter((g) => g !== "bulk") });
    Object.assign(policy.settings, {
      writes: true,
      escalationChannels: [f.general.id],
      fields: [...policy.settings.fields, "companies"],
      service: {
        automatic: false,
        first: 15,
        next: 30,
        resolution: 1440,
        capacity: 10,
        hours: { days: [1, 2, 3, 4, 5], start: 540, end: 1020, zone: "America/New_York" },
      },
    });
    await activate();
    expect((await localWork(deps, s)).suggestion).toBeNull();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, s)).suggestion?.text).toBe(reply);
    Object.assign(two, { rights: operatorRights });
    Object.assign(policy.settings, {
      service: {
        automatic: true,
        first: 15,
        next: 30,
        resolution: 1440,
        capacity: 10,
        hours: { days: [1, 2, 3, 4, 5], start: 540, end: 1020, zone: "America/New_York" },
      },
    });
    await activate();
    expect(await runSupportDraft(deps)).toBe(true);
    expect((await localWork(deps, s)).suggestion?.text).toBe(reply);
    expect(f.provider.calls).toHaveLength(1);
    expect((await health(deps, actor)).drafts).toMatchObject({ today: 1, ready: 1 });
  } finally {
    await close();
  }
});
