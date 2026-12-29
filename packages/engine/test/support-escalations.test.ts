import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { addChannelMember, createChannel } from "../src";
import { escalate, reviewEscalation, workLinks } from "../src/support-desk";
import { supportFixture } from "./support-desk.fixture";

test("native escalations minimize content and keep the same private forum thread through a confirmed close and reopen", async () => {
  const { f, deps, actor, second, policy, activate, sync, remote, webhook, close } = await supportFixture();
  try {
    const forum = await createChannel(f.db, actor.userId, actor.orgId, {
      name: "restricted",
      layout: "forum",
      visibility: "private",
    });
    Object.assign(policy.settings, { escalationChannels: [forum.id] });
    await activate();
    await sync();
    const s = { ...actor, externalId: "101", version: 1 };
    const request = {
      kind: "forum",
      channelId: forum.id,
      title: "Delivery investigation",
      body: "Please check today's batch",
    };
    await expect(reviewEscalation(deps, { ...s, userId: second.userId }, request)).rejects.toThrow();
    await expect(reviewEscalation(deps, s, { ...request, channelId: f.general.id })).rejects.toThrow();
    const { token, intent } = await reviewEscalation(deps, s, request);
    await expect(escalate(deps, s, { token, intent: { ...request, body: "tampered" } })).rejects.toThrow();
    const first = await escalate(deps, s, { token, intent });
    expect(first.state).toBe("done");
    await expect(escalate(deps, s, { token, intent })).rejects.toThrow();
    const next = await reviewEscalation(deps, s, request);
    await expect(escalate(deps, s, { token: next.token, intent })).rejects.toThrow();
    const refs = await workLinks(deps, s);
    expect(refs.links).toHaveLength(1);
    expect((await workLinks(deps, { ...s, userId: second.userId })).links).toEqual([]);
    const id = refs.links[0]?.id ?? "";
    const reload = async () => (await f.db.select().from(schema.messages).where(eq(schema.messages.id, id)))[0];
    const post = await reload();
    expect(post?.body).toBe(request.body);
    expect((post?.meta.forum as { status?: string } | undefined)?.status).toBe("open");
    const item = remote.conversations[0];
    if (!item) throw new Error();
    for (const state of ["closed", "open"]) {
      item.state = state;
      item.updated_at++;
      await webhook("101");
      await sync();
      const updated = await reload();
      expect(updated?.id).toBe(id);
      expect((updated?.meta.forum as { status?: string } | undefined)?.status).toBe(
        state === "closed" ? "resolved" : "open",
      );
      expect(updated?.body).toBe(request.body);
    }
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});

test("a task and chat escalation preserve both source and destination access and do not change provider resolution", async () => {
  const { deps, f, actor, second, policy, activate, sync, remote, close } = await supportFixture();
  try {
    Object.assign(policy.settings, { escalationChannels: [f.general.id] });
    await activate();
    await sync();
    const s = { ...actor, externalId: "101", version: 1 };
    const send = async (value: unknown) => {
      const { token, intent } = await reviewEscalation(deps, s, value);
      return escalate(deps, s, { token, intent });
    };
    expect((await send({ kind: "task", title: "Check carrier", body: "Check today's delivery receipts." })).state).toBe(
      "done",
    );
    const task = (await workLinks(deps, s)).links[0];
    if (!task) throw new Error();
    expect(task.type).toBe("task");
    expect((await workLinks(deps, { ...s, userId: second.userId })).links).toEqual([]);
    await expect(
      reviewEscalation(deps, { ...s, userId: second.userId }, { kind: "associate", type: "task", id: task.id }),
    ).rejects.toThrow();
    expect((await send({ kind: "channel", channelId: f.general.id, body: "Please check status." })).state).toBe("done");
    expect((await workLinks(deps, s)).links).toHaveLength(2);
    expect((await workLinks(deps, { ...s, userId: second.userId })).links).toEqual([]);
    const pending = await reviewEscalation(deps, s, {
      kind: "channel",
      channelId: f.general.id,
      body: "Review membership first.",
    });
    expect(pending.target).toHaveProperty("audience");
    expect(pending.target).not.toHaveProperty("memberSet");
    expect(JSON.stringify(pending.target)).not.toContain(actor.userId);
    await addChannelMember(f.db, actor.userId, actor.orgId, f.general.id, { userId: second.userId });
    await expect(escalate(deps, s, { token: pending.token, intent: pending.intent })).rejects.toThrow();

    expect((await workLinks(deps, { ...s, userId: second.userId })).links.map((t) => t.type)).toEqual(["message"]);
    expect(remote.writes).toHaveLength(0);
    expect(remote.conversations[0]?.state).toBe("open");
  } finally {
    await close();
  }
});
