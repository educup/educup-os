import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  type ApiClient,
  catchUpChannel,
  keys,
  type Message,
  messagesQuery,
  openConversation,
  type ReactionCount,
  settleReactions,
} from "../src/index";

const reaction = (emoji: string, ...userIds: string[]): ReactionCount => ({
  reaction: emoji,
  count: userIds.length,
  userIds,
  agentIds: [],
});
const at = "2026-12-01T10:00:00.000Z";
const msg = (id: string, over: Partial<Message> = {}): Message => ({
  id,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "rui" },
  body: `words of ${id}`,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: at,
  ...over,
});
const answering = (...pages: Message[][]) =>
  ({ chat: { messages: async () => pages.shift() ?? [] } }) as unknown as ApiClient;
const list = keys.messages("o1", "c1");
const kept = (qc: QueryClient, id: string) => qc.getQueryData<ReactionCount[]>(keys.reactions("o1", id));

test("a reaction of someone else's, given while I was in another conversation, shows when I come back", async () => {
  const qc = new QueryClient();
  // Heard while I was there, then nothing: the conversation was closed.
  qc.setQueryData(keys.reactions("o1", "m1"), [reaction("😀", "ana")], { updatedAt: Date.now() - 5000 });
  qc.setQueryData(keys.reactions("o1", "m2"), [reaction("😅", "rui")], { updatedAt: Date.now() - 5000 });
  const read = [msg("m1", { reactions: [reaction("😀", "ana"), reaction("😂", "rui")] }), msg("m2")];
  await qc.fetchQuery(messagesQuery(answering(read), "o1", "c1"));
  expect(kept(qc, "m1")).toEqual([reaction("😀", "ana"), reaction("😂", "rui")]);
  // Taken back meanwhile.
  expect(kept(qc, "m2")).toEqual([]);
});

test("one heard after the page was asked for stays, and so does one of mine on its way", () => {
  const qc = new QueryClient();
  const asked = Date.now();
  qc.setQueryData(keys.reactions("o1", "m1"), [reaction("🎉", "rui")], { updatedAt: asked + 5 });
  qc.setQueryData(keys.reactions("o1", "m2"), [reaction("👀", "ana")], { updatedAt: asked - 5 });
  void qc
    .getMutationCache()
    .build(qc, { mutationKey: ["reaction", "o1", "m2"], mutationFn: () => new Promise(() => {}) })
    .execute(undefined);
  settleReactions(qc, "o1", [msg("m1"), msg("m2")], asked);
  expect(kept(qc, "m1")).toEqual([reaction("🎉", "rui")]);
  expect(kept(qc, "m2")).toEqual([reaction("👀", "ana")]);
});

test("what a catch-up reads of the messages a list holds goes into them: their words, readers and reactions", async () => {
  const qc = new QueryClient();
  const delivery = (readCount: number) => ({ readCount, readAt: readCount ? at : null, deliveredAt: at });
  const before = [
    msg("m1", { delivery: delivery(0) }),
    msg("m2"),
    msg("m3", { reactions: [reaction("👀", "ana")] }),
    msg("m4", { delivery: delivery(2) }),
  ];
  qc.setQueryData(list, before);
  const off = new QueryObserver(qc, { queryKey: list, queryFn: async () => before, staleTime: 60_000 }).subscribe(
    () => {},
  );
  const read = [
    msg("m1", { delivery: delivery(1) }),
    msg("m2", { body: "said better", editedAt: "2026-12-01T10:05:00.000Z" }),
    msg("m3", { reactions: [reaction("👀", "ana", "rui")] }),
    // Fewer than a receipt heard since said.
    msg("m4", { delivery: delivery(1) }),
  ];
  await catchUpChannel(answering(read), qc, "o1", "c1", { recent: 20 });
  const now = qc.getQueryData<Message[]>(list) ?? [];
  expect(now.map((m) => m.id)).toEqual(["m1", "m2", "m3", "m4"]);
  expect(now[0]?.delivery?.readCount).toBe(1);
  expect([now[1]?.body, now[1]?.editedAt]).toEqual(["said better", "2026-12-01T10:05:00.000Z"]);
  expect(now[2]?.reactions).toEqual([reaction("👀", "ana", "rui")]);
  expect(now[3]?.delivery?.readCount).toBe(2);
  // Nothing new said: the very same list, so nothing draws.
  await catchUpChannel(answering(read), qc, "o1", "c1", { recent: 20 });
  expect(qc.getQueryData<Message[]>(list)).toBe(now);
  off();
});

test("back from a short loss of the connection, the page is read whole: what changed may be further up", async () => {
  const qc = new QueryClient();
  const limits: (number | undefined)[] = [];
  const page = Array.from({ length: 40 }, (_, i) =>
    msg(`m${i}`, { createdAt: new Date(Date.parse(at) + i * 1000).toISOString() }),
  );
  const api = {
    chat: {
      messages: async (_o: string, _c: string, { limit }: { limit?: number }) => {
        limits.push(limit);
        return page.slice(-(limit ?? 100));
      },
    },
  } as unknown as ApiClient;
  const close = openConversation(qc, "o1", "c1");
  const off = new QueryObserver(qc, messagesQuery(api, "o1", "c1")).subscribe(() => {});
  await new Promise((r) => setTimeout(r, 5));
  // Just opened: the page was read a moment ago.
  await catchUpChannel(api, qc, "o1", "c1", { recent: 20 });
  expect(limits).toEqual([100, 20]);
  const reconnectedAt = Date.now() + 1;
  page[3] = msg("m3", {
    createdAt: page[3]?.createdAt as string,
    body: "edited",
    editedAt: "2026-12-01T11:00:00.000Z",
  });
  await catchUpChannel(api, qc, "o1", "c1", { recent: 20, reconnectedAt });
  expect(limits).toEqual([100, 20, 100]);
  expect(qc.getQueryData<Message[]>(list)?.[3]?.body).toBe("edited");
  // One to be read again whole anyway (a long time away) is not read whole twice.
  void qc.invalidateQueries({ queryKey: list, refetchType: "none" });
  await catchUpChannel(api, qc, "o1", "c1", { recent: 20, reconnectedAt });
  expect(limits.at(-1)).toBe(20);
  off();
  close();
});
