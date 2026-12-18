import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  getMembership,
  joinOrganization,
  listMemberships,
  listMessages,
  openDm,
  postPersonMessage,
  requireChannelAccess,
  requirePermission,
  updateThread,
} from "../src";
import { addReaction } from "../src/context/feedback";
import { reviseMessage } from "../src/message-history";
import { addMember, setup } from "./fixtures";

test("a block prevents direct contact in both directions, even with a known channel id, but keeps history and shared channels", async () => {
  const f = await setup();
  try {
    const {
      db,
      org: { id: orgId },
      owner,
    } = f;
    const bia = await addMember(db, orgId, "member", "bia");
    const dm = await openDm(db, owner.id, orgId, { userId: bia.id });
    const post = (userId: string, channelId: string, threadId?: string) =>
      postPersonMessage(f, userId, orgId, channelId, { body: "hello", threadId });
    const first = await post(owner.id, dm.id);
    await db.insert(schema.moderationBlocks).values({ orgId, blockerId: bia.id, blockedId: owner.id });
    for (const [user, other] of [
      [owner, bia],
      [bia, owner],
    ] as const) {
      await expect(openDm(db, user.id, orgId, { userId: other.id })).rejects.toMatchObject({ name: "ForbiddenError" });
      await expect(post(user.id, dm.id)).rejects.toMatchObject({ name: "ForbiddenError" });
      await expect(post(user.id, dm.id, first.id)).rejects.toMatchObject({ name: "ForbiddenError" });
      await expect(addReaction(db, user.id, orgId, first.id, "+1")).rejects.toMatchObject({ name: "ForbiddenError" });
      expect((await listMessages(db, user.id, orgId, dm.id)).map((m) => m.id)).toEqual([first.id]);
    }
    await expect(
      reviseMessage(f, owner.id, orgId, first.id, { version: "", body: "edit", attachments: [], notify: false }),
    ).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(updateThread(f, owner.id, orgId, first.id, { title: "contact" })).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect((await post(owner.id, f.general.id)).body).toBe("hello");
    await db.delete(schema.moderationBlocks).where(eq(schema.moderationBlocks.orgId, orgId));
    expect((await post(bia.id, dm.id)).body).toBe("hello");
  } finally {
    await f.close();
  }
});

test("suspended membership is retained but cannot be used for boot, reading, posting or rejoining", async () => {
  const f = await setup();
  try {
    const {
      db,
      org: { id: orgId },
      owner,
    } = f;
    const { id: userId } = await addMember(db, orgId, "member", "bia");
    const dm = await openDm(db, userId, orgId, { userId: owner.id });
    await db.insert(schema.moderationSuspensions).values({ orgId, userId });
    expect(await getMembership(db, userId, orgId)).toBeNull();
    expect((await getMembership(db, userId, orgId, { includeBlocked: true }))?.role).toBe("member");
    expect(await listMemberships(db, userId)).toEqual([]);
    await expect(requirePermission(db, userId, orgId, "read")).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(requireChannelAccess(db, userId, orgId, dm.id)).rejects.toMatchObject({ name: "ForbiddenError" });
    await expect(postPersonMessage(f, userId, orgId, dm.id, { body: "hello" })).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    await expect(db.transaction((tx) => joinOrganization(tx, orgId, userId, "member"))).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    await db.delete(schema.moderationSuspensions).where(eq(schema.moderationSuspensions.orgId, orgId));
    expect((await requireChannelAccess(db, userId, orgId, dm.id)).channel.id).toBe(dm.id);
  } finally {
    await f.close();
  }
});
