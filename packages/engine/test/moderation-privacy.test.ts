import { expect, test } from "bun:test";
import { getMessage, moderationQueue, openDm, postPersonMessage, reportAbuse, resolveAbuse } from "../src";
import { addMember, setup } from "./fixtures";

test("reporting a private message never grants outsiders a preview or deletion rights", async () => {
  const f = await setup();
  try {
    const {
      db,
      owner,
      org: { id },
    } = f;
    const a = await addMember(db, id, "member", "one");
    const b = await addMember(db, id, "member", "two");
    const dm = await openDm(db, a.id, id, { userId: b.id });
    const m = await postPersonMessage(f, a.id, id, dm.id, { body: "private text" });
    const input = { messageId: m.id, reason: "Please investigate" };
    await expect(reportAbuse(db, owner.id, id, input)).rejects.toThrow();
    await reportAbuse(db, b.id, id, input);
    const { reports } = await moderationQueue(db, owner.id, id);
    expect(reports).toHaveLength(1);
    const [r] = reports;
    if (!r) throw Error("missing report");
    expect(r).toMatchObject({ canDelete: false, canSuspend: true, body: null, messageId: null, userId: a.id });
    await expect(resolveAbuse(f, owner.id, id, r.id, "delete")).rejects.toThrow();
    expect((await getMessage(db, id, m.id))?.body).toBe("private text");
    await resolveAbuse(f, owner.id, id, r.id, "dismiss");
  } finally {
    await f.close();
  }
});
