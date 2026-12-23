import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase, type DatabaseHandle, pgliteUrl, rowsOf, sql } from "@agenteschat/db";
import { dispatchHeld } from "../src/personal-agents/dispatch";

/** A request decided at its dispatch, on the server's own built-in database with a transaction's limit made short. */

const IDLE_MS = 400;
let folder: string;
let database: DatabaseHandle;
afterEach(async () => {
  await database?.close();
  rmSync(folder, { recursive: true, force: true });
});

async function setup() {
  folder = mkdtempSync(join(tmpdir(), "dispatch-"));
  database = createDatabase({
    url: pgliteUrl(join(folder, "db")),
    poolMax: 1,
    timeouts: { statementMs: 0, lockMs: 0, idleInTransactionMs: IDLE_MS },
  });
  await database.db.execute(sql`create table runs (id int primary key, reached boolean not null)`);
  await database.db.execute(sql`insert into runs values (1, false)`);
  const { db } = database;
  const log: string[] = [];
  const mark = () => db.execute(sql`update runs set reached = true`).then(() => void log.push("marked"));
  const decide = async (tx: Pick<typeof db, "execute">) => {
    const [run] = rowsOf<{ reached: boolean }>(await tx.execute(sql`select reached from runs for share`));
    if (run?.reached) throw new Error("refused");
  };
  return { db, log, mark, decide };
}

test("nothing changes what a request was decided on while it is out", async () => {
  const { db, log, mark, decide } = await setup();
  let marking: Promise<unknown> | undefined;
  const answer = await dispatchHeld(db, decide, async () => {
    marking = mark();
    await Bun.sleep(100);
    log.push("answered");
    return "sent";
  });
  await marking;
  expect([answer, ...log]).toEqual(["sent", "answered", "marked"]);
  // Refused, it doesn't start; failed, its own error is told and the database goes on.
  const start = () => Promise.resolve(log.push("started"));
  await expect(dispatchHeld(db, decide, start)).rejects.toThrow("refused");
  expect(log).not.toContain("started");
  await expect(
    dispatchHeld(
      db,
      async () => {},
      () => Promise.reject(new Error("no answer")),
    ),
  ).rejects.toThrow("no answer");
});

test("one longer than a transaction may wait is told as it ended, and lets everyone else go on", async () => {
  const { db, log, mark, decide } = await setup();
  let marking: Promise<unknown> | undefined;
  const send = async () => {
    marking = mark();
    await Bun.sleep(IDLE_MS * 2);
    log.push("answered");
    return "sent";
  };
  // Held to its end, the database ends the transaction: what was sent is told as failed.
  const toItsEnd = db.transaction(async (tx) => {
    await decide(tx);
    await Bun.sleep(IDLE_MS * 2);
    return "sent";
  });
  await expect(toItsEnd).rejects.toMatchObject({ code: "25P03" });
  expect(await dispatchHeld(db, decide, send, IDLE_MS / 2)).toBe("sent");
  await marking;
  expect(log).toEqual(["marked", "answered"]);
});
