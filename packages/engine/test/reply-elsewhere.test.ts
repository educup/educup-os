import { afterEach, beforeEach, expect, test } from "bun:test";
import { channelTopic } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  buildRunContext,
  createChannel,
  deleteMessage,
  insertMessage,
  listMessages,
  markThreadConfidential,
  openDm,
  postPersonMessage,
  quotedLine,
  type ReplyRef,
  reviseMessage,
} from "../src";
import { answeredProposal } from "../src/context/asked";
import { addMember, type Fixture, makePersonal, setup } from "./fixtures";

/** Quotes that leave their conversation (ADR 0334): a private reply, and a thread's message answered in its channel. */
let f: Fixture;
let bia: { id: string; name: string };
let caio: { id: string; name: string };
let withBia: string;
beforeEach(async () => {
  f = await setup();
  bia = await addMember(f.db, f.org.id, "member", "bia");
  caio = await addMember(f.db, f.org.id, "member", "caio");
  for (const p of [bia, caio])
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: p.id });
  withBia = (await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id })).id;
});
afterEach(() => f.close());

const post = (
  body: string,
  extra: { by?: string; at?: string; replyTo?: string; threadId?: string; openThread?: boolean } = {},
) => {
  const { by = f.owner.id, at = f.general.id, ...input } = extra;
  return postPersonMessage({ db: f.db, pubsub: f.pubsub }, by, f.org.id, at, { body, ...input });
};
const agentSays = (body: string, threadId?: string) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    ...(threadId ? { threadId } : {}),
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body,
  });
const quoteIn = async (channelId: string, id: string, reader = f.owner.id) =>
  (await listMessages(f.db, reader, f.org.id, channelId)).find((m) => m.id === id)?.meta.replyTo as
    | ReplyRef
    | undefined;
const refused = { code: "message.reply_elsewhere" };
const gone = { code: "message.reply_not_found" };

test("a private reply quotes a channel's or a thread's message in the DM with who wrote it, in the server's words", async () => {
  const said = await post("o contrato  venceu\nontem", { by: bia.id });
  const reply = await post("te explico aqui", { at: withBia, replyTo: said.id });
  expect(reply.meta.replyTo).toEqual({
    messageId: said.id,
    threadId: null,
    channelId: f.general.id,
    author: { type: "person", id: bia.id },
    authorName: bia.name,
    excerpt: "o contrato venceu ontem",
  });
  const root = await post("e o prazo?");
  const under = await post("sexta", { by: bia.id, threadId: root.id });
  expect((await post("sexta não dá", { at: withBia, replyTo: under.id })).meta.replyTo).toMatchObject({
    messageId: under.id,
    threadId: root.id,
    channelId: f.general.id,
  });
  // One of the DM itself says no other conversation.
  const here = await post("ok", { by: bia.id, at: withBia });
  expect((await post("certo", { at: withBia, replyTo: here.id })).meta.replyTo).not.toHaveProperty("channelId");
});

test("every other pair of conversations is refused", async () => {
  const other = await createChannel(f.db, f.owner.id, f.org.id, { name: "vendas" });
  const withCaio = (await openDm(f.db, f.owner.id, f.org.id, { userId: caio.id })).id;
  const said = await post("de Bia, no geral", { by: bia.id });
  const mine = await post("minha, no geral");
  const inDm = await post("de Bia, na DM", { by: bia.id, at: withBia });
  const dmRoot = await post("um assunto", { at: withBia });
  // Another channel, someone else's DM, my own words, a DM's thread, and a DM's words in a channel or another DM.
  await expect(post("x", { at: other.id, replyTo: said.id })).rejects.toMatchObject(refused);
  await expect(post("x", { at: withCaio, replyTo: said.id })).rejects.toMatchObject(refused);
  await expect(post("x", { at: withBia, replyTo: mine.id })).rejects.toMatchObject(refused);
  await expect(post("x", { at: withBia, threadId: dmRoot.id, replyTo: said.id })).rejects.toMatchObject(refused);
  await expect(post("x", { replyTo: inDm.id })).rejects.toMatchObject(refused);
  await expect(post("x", { at: withCaio, replyTo: inDm.id })).rejects.toMatchObject(refused);
  expect(await f.db.select().from(schema.messages).where(eq(schema.messages.body, "x"))).toEqual([]);
});

test("one I can't read, or that is gone, isn't there to quote", async () => {
  const closed = await createChannel(f.db, bia.id, f.org.id, { name: "diretoria", visibility: "private" });
  const withBiaOfCaio = (await openDm(f.db, caio.id, f.org.id, { userId: bia.id })).id;
  const secret = await post("só nosso", { by: bia.id, at: closed.id });
  await expect(post("x", { by: caio.id, at: withBiaOfCaio, replyTo: secret.id })).rejects.toMatchObject(gone);
  // The same answer as for one that never was, wherever it is asked from.
  await expect(post("x", { by: caio.id, replyTo: secret.id })).rejects.toMatchObject(gone);
  await expect(post("x", { at: withBia, replyTo: crypto.randomUUID() })).rejects.toMatchObject(gone);
  const said = await post("apago já", { by: bia.id });
  await deleteMessage(f, bia.id, f.org.id, said.id);
  await expect(post("x", { at: withBia, replyTo: said.id })).rejects.toMatchObject(gone);
});

test("a confidential message, one held to an audience and a personal agent's card are never quoted elsewhere", async () => {
  const root = await post("abre o registro", { by: bia.id });
  await post("em thread", { threadId: root.id, openThread: true });
  const under = await post("o cliente escreveu isto", { by: bia.id, threadId: root.id });
  const other = await post("outro assunto");
  await post("em thread também", { threadId: other.id, openThread: true });
  const held = await post("só para dois", { by: bia.id, threadId: other.id });
  // Held as its writer would have left it, past the database's gate for this one statement (as `makePersonal` does).
  await f.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx
      .update(schema.messages)
      .set({ audience: [f.owner.id, bia.id] })
      .where(eq(schema.messages.id, held.id));
  });
  await expect(post("x", { at: withBia, replyTo: held.id })).rejects.toMatchObject(refused);
  await expect(post("x", { replyTo: held.id })).rejects.toMatchObject(refused);
  await f.db.transaction((tx) =>
    markThreadConfidential(tx, { orgId: f.org.id, channelId: f.general.id, rootId: root.id }),
  );
  for (const id of [root.id, under.id])
    await expect(post("x", { at: withBia, replyTo: id })).rejects.toMatchObject(refused);
  await expect(post("x", { replyTo: under.id })).rejects.toMatchObject(refused);
  // In the thread itself it is quoted as before.
  expect((await post("aqui sim", { threadId: root.id, replyTo: under.id })).meta.replyTo).toMatchObject({
    messageId: under.id,
  });

  await makePersonal(f.db, f.agent.id, f.owner.id);
  const card = await agentSays("um rascunho");
  await f.db
    .update(schema.messages)
    .set({ meta: { actionCard: {} } })
    .where(eq(schema.messages.id, card.id));
  const dm = (await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id })).id;
  await expect(post("x", { at: dm, replyTo: card.id })).rejects.toMatchObject(refused);
});

test("a thread's message is answered in its channel's timeline, never in another channel", async () => {
  const root = await post("o login caiu");
  await post("abre a thread", { threadId: root.id, openThread: true });
  const under = await post("foi o cache", { by: bia.id, threadId: root.id });
  const reply = await post("era o cache", { replyTo: under.id });
  expect(reply.threadId).toBeNull();
  expect(reply.meta.replyTo).toEqual({
    messageId: under.id,
    threadId: root.id,
    author: { type: "person", id: bia.id },
    authorName: bia.name,
    excerpt: "foi o cache",
  });
  // A DM's own thread, the same.
  const dmRoot = await post("um assunto", { at: withBia });
  const dmUnder = await post("vi", { by: bia.id, at: withBia, threadId: dmRoot.id });
  expect((await post("bom", { at: withBia, replyTo: dmUnder.id })).meta.replyTo).toMatchObject({ threadId: dmRoot.id });
});

test("editing and deleting the original reach a private reply, whose DM is told to read again", async () => {
  const said = await post("antes", { by: bia.id });
  const reply = await post("sobre isso", { at: withBia, replyTo: said.id });
  const told: unknown[] = [];
  await f.pubsub.subscribe(channelTopic(withBia), (e) => void told.push(e));
  await reviseMessage(f, bia.id, f.org.id, said.id, {
    body: "depois",
    version: String(said.createdAt),
    attachments: [],
    notify: false,
  });
  expect((await quoteIn(withBia, reply.id))?.excerpt).toBe("depois");
  expect(told).toEqual([{ type: "message.revised", channelId: withBia }]);
  await deleteMessage(f, bia.id, f.org.id, said.id);
  expect(told).toHaveLength(2);
  const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, reply.id));
  expect(stored?.body).toBe("sobre isso");
  expect(JSON.stringify(stored?.meta)).not.toContain("depois");
});

test("a thread marked confidential takes its words out of what quoted it before", async () => {
  const root = await post("abre o registro");
  const under = await post("o dado do cliente", { by: bia.id, threadId: root.id });
  const other = await post("outro assunto", { by: bia.id });
  const direct = await post("te explico", { at: withBia, replyTo: under.id });
  const inChannel = await post("aqui também", { replyTo: under.id });
  const unrelated = await post("e este", { at: withBia, replyTo: other.id });
  await f.db.transaction((tx) =>
    markThreadConfidential(tx, { orgId: f.org.id, channelId: f.general.id, rootId: root.id }),
  );
  expect(await quoteIn(withBia, direct.id)).toMatchObject({ messageId: under.id, excerpt: "" });
  expect((await quoteIn(f.general.id, inChannel.id))?.excerpt).toBe("");
  expect((await quoteIn(withBia, unrelated.id))?.excerpt).toBe("outro assunto");
});

test("a private reply to an agent starts its turn in the DM, knowing what it answers and nothing around it", async () => {
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: f.agent.id }).catch(() => {});
  await post("um segredo do canal que a DM não conta", { by: bia.id });
  const said = await agentSays("Posso gravar que o time prefere sexta.");
  const dm = (await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id })).id;
  const trigger = await post("sim", { at: dm, replyTo: said.id });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  expect([run.agentId, run.channelId]).toEqual([f.agent.id, dm]);
  const seen = JSON.stringify((await buildRunContext(f.db, run, f.agent, { maxMessages: 30 })).messages);
  expect(seen).toContain(
    `(replying to ${f.agent.name}'s message in another conversation: \\"Posso gravar que o time prefere sexta.\\")`,
  );
  expect(seen).not.toContain("um segredo do canal");
  // The "sim" answers those words, for the check on what a person agreed to.
  expect(
    await answeredProposal({ db: f.db, orgId: f.org.id, agentId: f.agent.id, triggerMessageId: trigger.id }),
  ).toEqual({ body: "Posso gravar que o time prefere sexta.", quoted: true, outside: false });
});

test("quotedLine says the original is in another conversation, whatever it holds", () => {
  const line = (replyTo: Record<string, unknown>) => quotedLine({ replyTo: { authorName: "Ada", ...replyTo } });
  expect(line({ excerpt: "oi", channelId: "c" })).toBe('(replying to Ada\'s message in another conversation: "oi")\n');
  expect(line({ excerpt: "", channelId: "c" })).toBe("(replying to Ada in another conversation)\n");
  expect(line({ excerpt: "", mediaKind: "gif", channelId: "c" })).toBe(
    "(replying to Ada's GIF in another conversation)\n",
  );
});

test("the DM's other side hears of it as of any message there", async () => {
  const said = await post("alguém viu?", { by: bia.id });
  const reply = await post("eu vi", { at: withBia, replyTo: said.id });
  const jobs = await f.db
    .select({ payload: schema.outbox.payload })
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, "notifications.message")));
  expect(JSON.stringify(jobs)).toContain(reply.id);
});
