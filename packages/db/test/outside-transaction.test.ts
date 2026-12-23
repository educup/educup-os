import { expect, test } from "bun:test";
import { inTransaction, sql } from "../src";
import { createTestDatabase } from "./pglite";

test("a query sent past the open transaction its caller runs in fails at once, and as the database closes", async () => {
  const { db, close } = await createTestDatabase();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select 1`);
    // Caught, as a read that falls back does: said again on closing.
    const answer = await db.execute(sql`select 2`).then(
      () => "answered",
      () => "refused",
    );
    expect(answer).toBe("refused");
    await expect(db.transaction(async () => {})).rejects.toThrow("Asked outside the transaction");
    // The transaction itself goes on, and one inside it is a savepoint of its own.
    await tx.transaction((inner) => inner.execute(sql`select 3`));
  });
  await expect(close()).rejects.toThrow("select 2");
});

test("work a transaction started and left behind is outside it once it has ended", async () => {
  const { db, close } = await createTestDatabase();
  const ended = Promise.withResolvers<void>();
  let after: Promise<boolean> | undefined;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select 1`);
    expect(inTransaction()).toBe(true);
    after = ended.promise.then(async () => {
      await db.execute(sql`select 2`);
      return inTransaction();
    });
  });
  ended.resolve();
  expect(await after).toBe(false);
  await close();
});
