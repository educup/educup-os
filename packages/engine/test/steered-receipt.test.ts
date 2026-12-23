import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { drainOutbox, listMessages, postPersonMessage } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

test("a message that went into an agent's task and then got a run of its own names whose task that was", async () => {
  f = await setup({ reply: () => ({ chunks: ["Feito."] }) });
  const post = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  await post("@dev olha o deploy");
  await drainOutbox(f.db, f.handlers);
  const asked = await post("@dev e as notas da versão?");
  await drainOutbox(f.db, f.handlers);
  const runs = await f.db.select().from(schema.agentRuns);
  const task = runs.find((r) => r.triggerMessageId !== asked.id)?.id as string;
  const own = runs.find((r) => r.triggerMessageId === asked.id)?.id as string;
  const receipts = async () =>
    (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).find((m) => m.id === asked.id)?.receipts;
  const into = (...steeredRunIds: string[]) =>
    f.db.update(schema.messages).set({ meta: { steeredRunIds } }).where(eq(schema.messages.id, asked.id));
  expect((await receipts())?.steered).toBeUndefined();
  // Each agent has one entry, its own run first: the task it was sent into is told apart.
  await into(task);
  expect((await receipts())?.handled.map((h) => h.runId)).toEqual([own]);
  expect((await receipts())?.steered).toEqual([{ runId: task, agentId: f.agent.id }]);
  await into(own);
  expect((await receipts())?.steered).toBeUndefined();
});
