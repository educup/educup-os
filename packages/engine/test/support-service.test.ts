import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { currentCase, searchQueue, workload } from "../src/support-desk/queue";
import { liveTeamMetrics, serviceReport } from "../src/support-desk/reports";
import { assignOwner, distribute, distributeWork, setAvailability, teamService } from "../src/support-desk/service";
import { sweepSupportDeadlines } from "../src/support-inbox";
import { supportFixture } from "./support-desk.fixture";

const minute = 60000;
async function setup(capacity = 2, add = 0) {
  const f = await supportFixture();
  const { actor, second, policy, activate, remote, sync } = f;
  const [lead, operator] = policy.settings.mappings;
  if (!lead || !operator || !remote.conversations[0]) throw Error();
  Object.assign(lead, { deskRole: "supervisor", rights: deskRights });
  Object.assign(operator, {
    deskRole: "operator",
    rights: operatorRights,
    useSharedSender: true,
    providerAdminId: null,
    grants: operator.grants.filter((v) => v !== "bulk"),
  });
  Object.assign(policy.settings, { service: { automatic: true, first: 15, next: 30, resolution: 1440, capacity } });
  await activate();
  const at = Math.ceil(Date.now() / 1000) + 1;
  const now = new Date(at * 1000 + minute);
  const origin = remote.conversations[0];
  for (let i = 0; i < add; i++)
    remote.conversations.push({ ...origin, id: String(301 + i), contacts: { contacts: [{ id: String(150 + i) }] } });
  for (const v of remote.conversations.filter((v) => v.state === "open"))
    Object.assign(v, {
      waiting_since: at,
      created_at: at,
      updated_at: at,
      statistics: { count_conversation_parts: 0, last_contact_reply_at: at },
    });
  await sync();
  await sync();
  await sync();
  const show = async (userId: string, time = now) => {
    await f.f.db.insert(schema.presenceConnections).values({
      orgId: actor.orgId,
      userId,
      connectionId: crypto.randomUUID(),
      processId: crypto.randomUUID(),
      seenAt: time,
    });
  };
  const mine = (s: typeof actor) => searchQueue(f.deps, s, { view: "mine" });
  return { ...f, now, show, mine, at, actor, second };
}
test("each visible conversation belongs to one activity band and one channel, only supervisors have the breakdown", async () => {
  const { actor, second, now, deps, close } = await setup();
  try {
    for (const days of [7, 30, 90]) {
      const { insights, totals, since } = await serviceReport(deps, actor, days, now);
      if (!insights || !totals) throw Error("Expected a breakdown");
      expect(totals.cases).toBeGreaterThan(0);
      expect(insights.activity.reduce((n, item) => n + item.count, 0)).toEqual(totals.cases);
      expect(insights.activity[0]?.start).toEqual(since.toISOString());
      expect(insights.activity.at(-1)?.end).toEqual(now.toISOString());
      expect(insights.scores).toHaveLength(5);
      expect(insights.scores.reduce((n, v) => n + v, 0)).toEqual(totals.stars);
      expect(insights.chat + insights.email).toBeLessThanOrEqual(totals.cases);
    }
    expect((await serviceReport(deps, second, 7, now)).insights).toBeUndefined();
  } finally {
    await close();
  }
});
test("live counters are opt-in per Intercom team, filter the response and do not conflate unavailable metrics with zero", async () => {
  const { actor, second, deps, close } = await setup();
  try {
    const requests: string[] = [];
    let status = 200;
    deps.http = (async (url) => {
      requests.push(String(url));
      return Response.json(
        { data: [{ admin_id: "5", open: 3, idle: 1, snoozed: 2, private: "omit this" }] },
        { status },
      );
    }) as typeof fetch;
    await expect(liveTeamMetrics(deps, actor, "2")).rejects.toThrow();
    await expect(liveTeamMetrics(deps, second, "1")).rejects.toThrow();
    await expect(liveTeamMetrics(deps, actor, "")).rejects.toThrow();
    expect(requests).toHaveLength(0);
    const result = await liveTeamMetrics(deps, actor, "1");
    expect(requests).toEqual(["https://api.intercom.io/teams/1/metrics"]);
    expect(result.rows).toEqual([{ admin: "5", open: 3, idle: 1, snoozed: 2 }]);
    status = 403;
    expect(await liveTeamMetrics(deps, actor, "1")).toEqual({ available: false });
    status = 429;
    await expect(liveTeamMetrics(deps, actor, "1")).rejects.toThrow();
  } finally {
    await close();
  }
});
test("automatic work is local, respects capacity, presence, grace and case access and is stable with two workers", async () => {
  const { actor, second, outsider, mine, now, show, remote, deps, f, close } = await setup(1, 2);
  try {
    expect(await distribute(deps, actor, now)).toBe(0);
    await show(actor.userId);
    await show(second.userId);
    expect((await teamService(deps, actor, now)).people.every((p) => p.state === "available")).toBe(true);
    expect(await distribute(deps, actor, new Date(now.getTime() - 45000))).toBe(0);
    const [one, two] = await Promise.all([distributeWork(deps, now), distributeWork(deps, now)]);
    expect(one + two).toBe(2);
    expect((await mine(actor)).items).toHaveLength(1);
    const owned = await mine(second);
    expect(owned.counts?.mine).toBe(1);
    expect(owned.items[0]).toMatchObject({ phase: "first", admin: "5", ownerId: second.userId });
    expect((await searchQueue(deps, actor, { view: "unassigned" })).items).toHaveLength(1);
    expect((await teamService(deps, second, now)).people.find((p) => p.id === actor.userId)?.load).toBeUndefined();
    expect(
      (await f.db.select().from(schema.notifications)).filter((v) => v.groupKey?.startsWith("support:assignment")),
    ).toHaveLength(2);
    await expect(teamService(deps, outsider)).rejects.toThrow();
    expect((await serviceReport(deps, actor, 30, now)).totals).toMatchObject({
      cases: 5,
      replies: 0,
      first: null,
      resolved: 0,
    });
    expect((await serviceReport(deps, second, 30, now)).totals).toBeUndefined();
    await expect(workload(deps, second)).rejects.toThrow();
    const { rows } = await workload(deps, actor);
    expect(rows.reduce((n, r) => n + r.active, 0)).toBe(3);
    expect(rows.reduce((n, r) => n + r.unowned, 0)).toBe(1);
    expect(rows.reduce((n, r) => n + r.waiting, 0)).toBe(3);
    // A conversation can miss both targets. It should appear once, and
    // deadlines from the other, closed conversations should never count.
    const due = new Date(now.getTime() - 10 * minute);
    const cases = schema.supportConversations;
    await f.db.update(cases).set({ slaDueAt: null, resolutionDueAt: due }).where(eq(cases.orgId, actor.orgId));
    const overdue = async () => (await workload(deps, actor)).rows.reduce((n, r) => n + r.overdue, 0);
    const filtered = async () => (await searchQueue(deps, actor, { state: "all", sla: "overdue" })).items;
    expect(await overdue()).toBe(3);
    expect(await filtered()).toHaveLength(3);
    expect((await serviceReport(deps, actor, 30, now)).totals?.overdue).toBe(3);
    await f.db.update(cases).set({ slaDueAt: due }).where(eq(cases.orgId, actor.orgId));
    expect(await overdue()).toBe(3);
    expect(await filtered()).toHaveLength(3);
    expect((await serviceReport(deps, actor, 30, now)).totals?.overdue).toBe(3);
    expect((await serviceReport(deps, actor, 7, now)).until).toEqual(now);
    await expect(serviceReport(deps, outsider, 30, now)).rejects.toThrow();
    await expect(serviceReport(deps, actor, 365, now)).rejects.toThrow();
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("a transfer invalidates the old case version, moves the personal inbox and sends each alert once", async () => {
  const { actor, second, outsider, deps, remote, now, mine, f, close } = await setup();
  try {
    const key = { ...actor, ...(await currentCase(deps, actor, "101")) };
    await expect(assignOwner(deps, key, { userId: outsider.userId })).rejects.toThrow();
    const take = await assignOwner(deps, key, { userId: actor.userId }, now);
    await expect(assignOwner(deps, key, { userId: second.userId }, now)).rejects.toThrow();
    expect((await mine(actor)).items).toHaveLength(1);
    const to = await assignOwner(deps, { ...actor, ...take }, { userId: second.userId }, now);
    expect(to.version).toBe(take.version + 1);
    expect((await mine(actor)).items).toHaveLength(0);
    expect((await mine(second)).items[0]?.version).toBe(to.version);
    const later = (min: number) => new Date(now.getTime() + min * minute);
    expect(await sweepSupportDeadlines(f.db, f.pubsub, later(16))).toBe(1);
    expect(await sweepSupportDeadlines(f.db, f.pubsub, later(16))).toBe(0);
    expect(await sweepSupportDeadlines(f.db, f.pubsub, later(1441))).toBe(1);
    expect(await sweepSupportDeadlines(f.db, f.pubsub, later(1441))).toBe(0);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
test("an absence overrides activity, returning customers retain continuity and a revoked assignee is cleared", async () => {
  const { actor, second, policy, activate, deps, now, at, show, sync, remote, mine, f, close } = await setup(3);
  try {
    await show(actor.userId);
    await show(second.userId);
    await setAvailability(deps, actor, {
      mode: "available",
      absent: { from: now.getTime() - minute, until: now.getTime() + minute },
    });
    expect(await distribute(deps, actor, now)).toBe(1);
    expect((await mine(second)).items[0]?.externalId).toBe("101");
    await setAvailability(deps, actor, { mode: "auto" });
    const follow = remote.conversations[2];
    if (!follow) throw Error();
    Object.assign(follow, {
      state: "open",
      updated_at: at + 1,
      waiting_since: at + 1,
      statistics: { last_contact_reply_at: at + 1 },
    });
    await sync();
    await sync();
    expect(await distribute(deps, actor, now)).toBe(1);
    expect((await mine(second)).items).toHaveLength(2);
    policy.settings.mappings.splice(1, 1);
    await activate();
    expect(
      await f.db
        .select()
        .from(schema.supportConversations)
        .where(eq(schema.supportConversations.ownerId, second.userId)),
    ).toHaveLength(0);
    await expect(mine(second)).rejects.toThrow();
  } finally {
    await close();
  }
});
