import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Database, eq, schema } from "@agenteschat/db";
import { openDm } from "../src";
import { insertMessageWithRuns, type MessageAuthor } from "../src/messages";
import { type Fixture, setup } from "./fixtures";

/**
 * The one statement a message is written in leaves out the branches that can't have a row for it (ADR 0329, addendum:
 * writes). What it writes is guarded by the tests of each branch; here, that it stays small, and that what the caller
 * says of the channel changes nothing of the result.
 */
let f: Fixture;
let dm: { id: string };
beforeAll(async () => {
  f = await setup();
  dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
});
afterAll(() => f.close());

const UNDO = new Error("undo");
type Options = Parameters<typeof insertMessageWithRuns>[2];
interface Said {
  channelId: string;
  body: string;
  threadId?: string | null;
  author?: MessageAuthor;
}

/** Writes a message, reads what came of it, and takes it back: with the length of its longest statement. */
async function write(said: Said, options: Options) {
  let length = 0;
  let out: unknown;
  await f.db
    .transaction(async (tx) => {
      const render = (tx as unknown as { dialect: { sqlToQuery(q: unknown): { sql: string } } }).dialect;
      const measured = new Proxy(tx, {
        get(target, key) {
          const value = Reflect.get(target, key, target);
          if (key !== "execute") return typeof value === "function" ? value.bind(target) : value;
          return (query: Parameters<Database["execute"]>[0]) => {
            length = Math.max(length, render.sqlToQuery(query).sql.length);
            return target.execute(query);
          };
        },
      });
      const { message, runs, ...rest } = await insertMessageWithRuns(
        measured as never,
        { orgId: f.org.id, author: { type: "person", userId: f.owner.id }, ...said },
        options,
      );
      const jobs = await tx.select().from(schema.outbox).where(eq(schema.outbox.createdAt, message.createdAt));
      const { id: _, createdAt: __, stretchId: ___, ...written } = message;
      out = {
        written,
        agents: runs.map((r) => [r.agentId, r.replyInThread]),
        rest,
        jobs: jobs.map((j) => j.kind).sort(),
      };
      throw UNDO;
    })
    .catch((error) => {
      if (error !== UNDO) throw error;
    });
  return { length, out: out as { agents: [string, boolean][]; jobs: string[] } };
}

const agent = (): MessageAuthor => ({ type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null });

test("the messages people and agents write most take a small statement", async () => {
  const channelId = f.general.id;
  const plain = await write({ channelId, body: "good morning" }, { startRuns: true, channelKind: "channel" });
  expect(plain.length).toBeLessThan(30_000);
  expect(plain.out.agents).toEqual([]);
  const reply = await write({ channelId, body: "done", author: agent() }, { startRuns: false });
  expect(reply.length).toBeLessThan(18_000);
  const mention = await write(
    { channelId, body: `@${f.agent.handle} good morning` },
    { startRuns: true, channelKind: "channel" },
  );
  expect(mention.length).toBeLessThan(36_000);
  expect(mention.out.agents).toEqual([[f.agent.id, false]]);
});

test("the channel's kind, told or not, writes the same", async () => {
  const root = await insertMessageWithRuns(
    f.db,
    { orgId: f.org.id, channelId: f.general.id, author: agent(), body: "what do you think?" },
    { startRuns: false },
  );
  const cases: [Said, NonNullable<Options["channelKind"]>][] = [
    [{ channelId: f.general.id, body: "good morning" }, "channel"],
    [{ channelId: f.general.id, body: `@${f.agent.handle} hi` }, "channel"],
    [{ channelId: f.general.id, body: "in the thread", threadId: root.message.id }, "channel"],
    [{ channelId: f.general.id, body: "done", author: agent() }, "channel"],
    [{ channelId: dm.id, body: "good morning" }, "dm"],
    [{ channelId: dm.id, body: `@${f.agent.handle} hi` }, "dm"],
  ];
  for (const [said, channelKind] of cases) {
    const startRuns = !said.author;
    const told = await write(said, { startRuns, channelKind });
    expect(told.out).toEqual((await write(said, { startRuns })).out);
    // In a DM what names nobody is for its agent.
    if (channelKind === "dm") expect(told.out.agents).toEqual([[f.agent.id, false]]);
  }
});
