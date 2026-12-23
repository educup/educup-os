import { afterEach, expect, test } from "bun:test";
import { countQueries, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  createArtifact,
  insertMessage,
  listMessages,
  listMessagesWithCards,
  messageCards,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { heldRun } from "./held-run";

let f: Fixture;
afterEach(() => f?.close());

const table = (cell: string) => ({ kind: "table" as const, columns: ["A"], rows: [[cell]] });

test("a page read with its cards is the page and then its cards, for each person", async () => {
  f = await setup({});
  const [bia, caio] = [
    await addMember(f.db, f.org.id, "member", "Bia"),
    await addMember(f.db, f.org.id, "member", "Caio"),
  ];
  for (const p of [bia, caio]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: p.id });
  const file = (title: string) =>
    createArtifact(f.artifactDeps, { type: "person", userId: bia.id }, f.org.id, {
      title,
      channelId: f.general.id,
      content: table(title),
    });
  const [open, gone, held] = [await file("open"), await file("gone"), await file("held")];
  const say = (body: string, meta: Record<string, unknown> = {}) =>
    insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: bia.id },
      body,
      meta,
    });
  const ref = (a: { id: string }) => ({ id: a.id, version: 1, title: "t" });
  const compare = async () => {
    for (const p of [f.owner, bia, caio]) {
      const messages = await listMessages(f.db, p.id, f.org.id, f.general.id);
      const cards = await messageCards(f.artifactDeps, p.id, f.org.id, messages);
      const both = await listMessagesWithCards(f.artifactDeps, p.id, f.org.id, f.general.id);
      expect(JSON.stringify(both)).toBe(JSON.stringify({ messages, cards }));
    }
  };
  await say("nothing");
  await say("one", { artifacts: [ref(open)] });
  await compare();
  // Here the page's rows ask for files its messages don't: a deleted one, and one held from Caio.
  await say("three", { artifacts: [ref(gone), ref(open), ref(held)] });
  await f.db.update(schema.artifacts).set({ deletedAt: new Date() }).where(eq(schema.artifacts.id, gone.id));
  await f.db
    .update(schema.artifactVersions)
    .set({ runId: await heldRun(f, bia.id) })
    .where(eq(schema.artifactVersions.artifactId, held.id));
  await compare();
  const seen = await listMessagesWithCards(f.artifactDeps, caio.id, f.org.id, f.general.id);
  expect(JSON.stringify(seen)).not.toContain(held.id);
  expect(JSON.stringify(seen.messages)).toContain('"deleted":true');
});

test("the cards that were read first cost no second read", async () => {
  f = await setup({});
  const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "x",
    channelId: f.general.id,
    content: table("x"),
  });
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "x",
    meta: { artifacts: [{ id: file.id, version: 1, title: "x" }] },
  });
  const apart = await countQueries(async () => {
    const messages = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    return messageCards(f.artifactDeps, f.owner.id, f.org.id, messages);
  });
  const together = await countQueries(() => listMessagesWithCards(f.artifactDeps, f.owner.id, f.org.id, f.general.id));
  expect(together.queries).toBe(apart.queries);
});
