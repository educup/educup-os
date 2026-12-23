import { afterEach, expect, test } from "bun:test";
import { createPostgresRateLimiter } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { INTEGRATION_RATE, type IntegrationPrincipal, importForum, TooManyError, upsertAlert } from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * An app's alerts and forum posts are counted in the transaction that writes them: on another connection of the pool,
 * a pool's worth of posts at once each held one and waited for a second.
 */

let f: Fixture;
let limiter: ReturnType<typeof createPostgresRateLimiter>;
afterEach(async () => {
  limiter?.stop();
  await f?.close();
});

async function app(layout: "alerts" | "forum") {
  f = await setup();
  limiter = createPostgresRateLimiter(f.db);
  await f.db.update(schema.channels).set({ layout }).where(eq(schema.channels.id, f.general.id));
  const [row] = await f.db
    .insert(schema.integrationApps)
    .values({
      orgId: f.org.id,
      name: "Monitor",
      color: "teal",
      tokenHash: "hash",
      tokenHint: "hint",
      createdByUserId: f.owner.id,
    })
    .returning();
  const p: IntegrationPrincipal = {
    kind: "integration",
    appId: row?.id as string,
    orgId: f.org.id,
    name: "Monitor",
    color: "teal",
    channels: new Map([[f.general.id, { canPost: true }]]),
  };
  return { p, deps: { db: f.db, pubsub: f.pubsub, rateLimiter: limiter } };
}
const orStuck = <T>(work: Promise<T>) => Promise.race([work, Bun.sleep(5000).then(() => "stuck" as const)]);
const counted = async (appId: string) => (await limiter.peek(`integration:pm:${appId}`))?.count ?? 0;

test("an alert is counted with its message, and the one past the limit is refused and not kept", async () => {
  const { p, deps } = await app("alerts");
  const alert = { title: "CPU high", content: "above 90%", severity: "critical" as const };
  expect(await orStuck(upsertAlert(deps, p, f.general.id, "cpu", alert))).toMatchObject({ count: 1 });
  expect(await counted(p.appId)).toBe(1);
  for (let n = 1; n < INTEGRATION_RATE.postsMinute.limit; n++)
    await limiter.consume(`integration:pm:${p.appId}`, INTEGRATION_RATE.postsMinute);
  await expect(upsertAlert(deps, p, f.general.id, "disk", alert)).rejects.toBeInstanceOf(TooManyError);
  // Refused again, and again: the window stays full until it ends.
  await expect(upsertAlert(deps, p, f.general.id, "disk", alert)).rejects.toBeInstanceOf(TooManyError);
  expect(await counted(p.appId)).toBe(INTEGRATION_RATE.postsMinute.limit);
});

test("a forum post from an app is counted with its message", async () => {
  const { p, deps } = await app("forum");
  const post = { title: "Late order", content: "It never came", status: "open", tags: [], priority: "normal" };
  const made = await orStuck(importForum(deps, p, f.general.id, "t-1", post as never));
  expect(made).toMatchObject({ channel_id: f.general.id, post_id: expect.any(String) });
  expect(await counted(p.appId)).toBe(1);
});
