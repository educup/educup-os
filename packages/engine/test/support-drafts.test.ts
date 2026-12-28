import { expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import { localWork } from "../src/support-desk/collaboration";
import { runSupportDraft } from "../src/support-desk/drafts";
import { currentCase } from "../src/support-desk/queue";
import { health } from "../src/support-desk/sync";
import { supportFixture } from "./support-desk.fixture";

const reply = "Please check your receipt and let us know if you still need help.";
async function installed() {
  const x = await supportFixture(reply);
  const { f, deps, policy, actor, activate, sync, remote } = x;
  deps.gateway = f.gateway;
  Object.assign(policy.settings, { assistantId: f.agent.id, autoDraftFor: actor.userId, writes: false });
  await activate();
  await sync();
  await sync();
  let at = Math.floor(Date.now() / 1000);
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
    await x.webhook("101", crypto.randomUUID(), "conversation.user.replied");
    await sync();
    return { ...actor, ...(await currentCase(deps, actor, "101")) };
  }
  return { ...x, inbound };
}

test("one live inbound event yields one reviewable suggestion, independent of operator drafts, without a provider action", async () => {
  const { inbound, remote, f, actor, second, outsider, deps, close, webhook, sync, activate, policy } =
    await installed();
  try {
    expect(await runSupportDraft(deps)).toBe(false);
    const s = await inbound();
    await webhook("101", crypto.randomUUID(), "conversation.user.replied");
    await sync();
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
    await expect(localWork(deps, s)).rejects.toThrow();
    Object.assign(policy.settings, { autoDraftFor: null });
    await activate();
    expect(await runSupportDraft(deps)).toBe(false);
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
