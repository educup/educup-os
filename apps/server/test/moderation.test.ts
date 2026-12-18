import { afterEach, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());
test("reports enforce membership, administrator actions and reversible suspensions over HTTP", async () => {
  t = await createTestServer();
  const owner = browser(t);
  const { user } = (await (await signUp(owner, "owner@example.com")).json()) as { user: { id: string } };
  const { orgId, channelId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const root = `/api/app/organizations/${orgId}`;
  const mod = root + "/moderation";
  const queue = async () =>
    (await (await owner(mod + "/queue")).json()) as {
      reports: { id: string; body: string | null; userId: string; canSuspend: boolean; canDelete: boolean }[];
      suspended: { userId: string }[];
    };
  const post = async () =>
    (await (await member(root + `/channels/${channelId}/messages`, { json: { body: "a test message" } })).json()) as {
      id: string;
    };
  expect((await member(mod + "/queue")).status).toBe(403);
  expect((await member(mod + "/report", { json: { userId: user.id, reason: "  " } })).status).toBe(400);
  expect((await member(mod + "/report", { json: { userId: user.id, reason: "test" } })).status).toBe(204);
  const [first] = (await queue()).reports;
  expect(first?.canSuspend).toBe(false);
  const resolve = (who: typeof member, id: string, action: string) => who(mod + "/resolve", { json: { id, action } });
  expect((await resolve(owner, first!.id, "suspend")).status).toBe(403);
  expect((await resolve(member, first!.id, "dismiss")).status).toBe(403);
  expect((await resolve(owner, first!.id, "dismiss")).status).toBe(204);
  const msg = await post();
  expect((await owner(mod + "/report", { json: { messageId: msg.id, reason: "test" } })).status).toBe(204);
  const [second] = (await queue()).reports;
  expect(second).toMatchObject({ body: "a test message", canSuspend: true, canDelete: true });
  expect((await resolve(owner, second!.id, "delete")).status).toBe(204);
  expect((await resolve(owner, second!.id, "delete")).status).toBe(404);
  const userId = second!.userId;
  for (const blocked of [true, false]) {
    expect((await owner(mod + "/block", { json: { userId, blocked } })).status).toBe(204);
    expect(await (await owner(mod + "/blocks")).json()).toEqual(blocked ? [userId] : []);
    expect(await (await member(mod + "/blocks")).json()).toEqual([]);
  }
  expect((await owner(mod + "/report", { json: { userId, reason: "test" } })).status).toBe(204);
  expect((await resolve(owner, (await queue()).reports[0]!.id, "suspend")).status).toBe(204);
  expect((await member(root + "/channels")).status).toBe(403);
  expect((await queue()).suspended[0]?.userId).toBe(userId);
  expect((await owner(mod + "/restore", { json: { userId } })).status).toBe(204);
  expect((await member(root + "/channels")).status).toBe(200);
  expect(await queue()).toEqual({ reports: [], suspended: [] });
});
