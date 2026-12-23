import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { listDms, MAX_DM_UNREAD, openDm } from "../src/dms";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

test("a DM's unread stops where the apps stop counting", async () => {
  f = await setup({});
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const dm = await openDm(f.db, bia.id, f.org.id, { userId: f.owner.id });
  const say = (n: number) =>
    f.db.insert(schema.messages).values(
      Array.from({ length: n }, (_, i) => ({
        orgId: f.org.id,
        channelId: dm.id,
        authorType: "person" as const,
        authorUserId: bia.id,
        body: `${i}`,
      })),
    );
  const unread = async () => (await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === dm.id)?.unread;
  await say(7);
  expect(await unread()).toBe(7);
  await say(MAX_DM_UNREAD + 20);
  expect(await unread()).toBe(MAX_DM_UNREAD);
});
