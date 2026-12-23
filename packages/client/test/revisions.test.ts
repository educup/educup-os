import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { keys } from "../src/api/keys";
import { type Revise, refusedRevision, reviseMessages, reviseMutation } from "../src/api/message-history";
import { messagesQuery } from "../src/api/queries";
import { withRevisions } from "../src/api/revisions";
import { type ApiClient, ApiError, type ChannelEvent, type Message } from "../src/index";

const [ORG, CH] = ["org", "general"];
const at = (s: number) => new Date(Date.UTC(2026, 0, 5, 10, 0, s)).toISOString();
const message = (id: string, over: Partial<Message> = {}): Message => ({
  id,
  channelId: CH,
  threadId: null,
  author: { type: "person", id: "me" },
  body: "helo",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  clientId: null,
  createdAt: at(1),
  ...over,
});
type Sent = {
  id: string;
  version: string;
  body: string;
  answer: (m: Partial<Message>) => void;
  refuse: (e: unknown) => void;
};

/** A cache with `list` in the conversation, and a server that answers each edit when told to. */
function setup(list: Message[]) {
  const qc = new QueryClient();
  const sent: Sent[] = [];
  const api = {
    messageHistory: {
      edit: (_org: string, id: string, input: { body: string; version: string }) =>
        new Promise<Message>((ok, refuse) => {
          const base = list.find((m) => m.id === id) as Message;
          sent.push({ id, ...input, refuse, answer: (m) => ok({ ...base, body: input.body, ...m }) });
        }),
    },
  } as unknown as ApiClient;
  const key = keys.messages(ORG, CH);
  qc.setQueryData(key, list, { updatedAt: Date.now() });
  const words = (id = "m") => qc.getQueryData<Message[]>(key)?.find((m) => m.id === id)?.body;
  const now = (id = "m") => qc.getQueryData<Message[]>(key)?.find((m) => m.id === id) as Message;
  const save = (body: string, m: Message = now(), more: Partial<Revise> = {}, onRefused?: () => void) => {
    const input = { body, notify: false, attachments: [], ...more };
    return qc
      .getMutationCache()
      .build(qc, reviseMutation(api, qc, ORG, m, onRefused))
      .execute(input)
      .catch(() => null);
  };
  const stale = () =>
    qc
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.isInvalidated)
      .map((q) => q.queryKey.slice(2).join("/"));
  return { qc, api, sent, key, words, now, save, stale };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const revised = (m: Message, more: Partial<Extract<ChannelEvent, { type: "message.revised" }>> = {}) =>
  ({ type: "message.revised", channelId: CH, messageId: m.id, message: m, excerpt: m.body, ...more }) as const;

describe("an edit shows at once and is the server's from its answer on", () => {
  test("in every copy of the message, its reactions kept, and nothing is read again", async () => {
    const reactions = [{ reaction: "+1", count: 1, userIds: ["ana"] }];
    const root = message("root", {
      replies: { count: 1, lastAt: at(1), latest: [message("m", { threadId: "root" })] },
    });
    const quote = message("q", { meta: { replyTo: { messageId: "m", excerpt: "helo", authorName: "Me" } } });
    const s = setup([
      root,
      message("m", { reactions, delivery: { readCount: 1, readAt: at(2), deliveredAt: at(2) } }),
      quote,
    ]);
    s.qc.setQueryData(keys.olderPages(ORG, CH), { pages: [message("m")], done: true });
    s.qc.setQueryData(keys.pins(ORG, CH), [{ messageId: "m", channelId: CH, message: message("m") }]);
    const done = s.save("hello");
    // In the same tick as the save.
    expect(s.words()).toBe("hello");
    expect(s.now().reactions).toEqual(reactions);
    // Who read it read other words.
    expect(s.now().delivery).toBeUndefined();
    expect(s.now("root").replies?.latest[0]?.body).toBe("hello");
    expect(s.now("q").meta?.replyTo).toMatchObject({ excerpt: "hello" });
    expect(s.qc.getQueryData<{ pages: Message[] }>(keys.olderPages(ORG, CH))?.pages[0]?.body).toBe("hello");
    expect(s.qc.getQueryData<{ message: Message }[]>(keys.pins(ORG, CH))?.[0]?.message.body).toBe("hello");
    await tick();
    s.sent[0]?.answer({ editedAt: at(5) });
    await done;
    expect(s.now()).toMatchObject({ body: "hello", editedAt: at(5), reactions });
    // Its own news, from the socket: already here.
    const before = s.now();
    reviseMessages(s.qc, ORG, revised({ ...message("m"), body: "hello", editedAt: at(5) }));
    expect(s.now()).toBe(before);
    expect(s.stale()).toEqual([]);
  });

  test("refused, the words from before come back, what was written is kept, and its editor hears of it once", async () => {
    const s = setup([message("m")]);
    let refused = 0;
    const done = s.save("hello", s.now(), { files: [{ id: "f", title: "a.pdf" }] }, () => refused++);
    await tick();
    s.sent[0]?.refuse(new ApiError(403, "forbidden", "No"));
    await done;
    expect(s.now()).toMatchObject({ body: "helo" });
    expect(s.now().editedAt).toBeUndefined();
    expect(refused).toBe(1);
    expect(refusedRevision("m")?.input).toMatchObject({ body: "hello", files: [{ id: "f", title: "a.pdf" }] });
    // Saved again, it goes against the same version, and what was kept is let go.
    const again = s.save("hello");
    expect(refusedRevision("m")).toBeUndefined();
    await tick();
    expect(s.sent.map((e) => e.version)).toEqual([at(1), at(1)]);
    s.sent[1]?.answer({ editedAt: at(6) });
    await again;
    expect(s.now()).toMatchObject({ body: "hello", editedAt: at(6) });
  });

  test("offline it is never shown as saved: the words come back at once and the conversation is read", async () => {
    const s = setup([message("m")]);
    const done = s.save("hello");
    await tick();
    s.sent[0]?.refuse(new TypeError("Failed to fetch"));
    await done;
    expect(s.words()).toBe("helo");
    expect(refusedRevision("m")?.input.body).toBe("hello");
    // Its answer may be what was lost.
    expect(s.stale()).toEqual(["channel/general/messages"]);
  });
});

describe("edits, reads and other devices at the same time", () => {
  test("two quick edits go one after the other, each over the one before, and the last words show all along", async () => {
    const s = setup([message("m")]);
    const seen: (string | undefined)[] = [];
    s.qc.getQueryCache().subscribe(() => seen.push(s.words()));
    const one = s.save("hello");
    const two = s.save("hello there");
    expect(s.words()).toBe("hello there");
    await tick();
    expect(s.sent.map((e) => e.body)).toEqual(["hello"]);
    s.sent[0]?.answer({ editedAt: at(5) });
    await one;
    await tick();
    // The second against the version the first made.
    expect(s.sent.map((e) => [e.body, e.version])).toEqual([
      ["hello", at(1)],
      ["hello there", at(5)],
    ]);
    // The first one's news, late: it doesn't bring its words back.
    reviseMessages(s.qc, ORG, revised({ ...message("m"), body: "hello", editedAt: at(5) }));
    expect(s.words()).toBe("hello there");
    s.sent[1]?.answer({ editedAt: at(6) });
    await two;
    expect(s.now()).toMatchObject({ body: "hello there", editedAt: at(6) });
    expect(seen.indexOf("hello there")).toBeGreaterThan(-1);
    expect(seen.slice(seen.indexOf("hello there"))).not.toContain("hello");
  });

  test("the first of two refused, the second still goes, over the version from before", async () => {
    const s = setup([message("m")]);
    const one = s.save("hello");
    const two = s.save("hello there");
    await tick();
    s.sent[0]?.refuse(new ApiError(500, "internal", "No"));
    await one;
    expect(s.words()).toBe("hello there");
    await tick();
    expect(s.sent[1]?.version).toBe(at(1));
    s.sent[1]?.answer({ editedAt: at(6) });
    await two;
    expect(s.words()).toBe("hello there");
  });

  test("a read that left before the edit doesn't bring the old words back, on its way or answered", async () => {
    const s = setup([message("m")]);
    const read = () => {
      const api = { chat: { messages: async () => [message("m")] } } as unknown as ApiClient;
      return s.qc.fetchQuery({ ...messagesQuery(api, ORG, CH), staleTime: 0 });
    };
    const done = s.save("hello");
    await read();
    expect(s.words()).toBe("hello");
    s.sent[0]?.answer({ editedAt: at(5) });
    await done;
    await read();
    expect(s.now()).toMatchObject({ body: "hello", editedAt: at(5) });
    // One made elsewhere since is newer than what this app knew.
    const newer = message("m", { body: "bye", editedAt: at(9) });
    expect(withRevisions(s.qc, ORG, [newer])[0]).toBe(newer);
    expect(withRevisions(s.qc, ORG, [message("m")])[0]?.body).toBe("bye");
  });

  test("edited in another tab while the editor was open: the server hears the version the person saw", async () => {
    const s = setup([message("m")]);
    const opened = s.now();
    reviseMessages(s.qc, ORG, revised(message("m", { body: "from the other tab", editedAt: at(4) })));
    expect(s.words()).toBe("from the other tab");
    const done = s.save("hello", opened);
    await tick();
    expect(s.sent[0]?.version).toBe(at(1));
    s.sent[0]?.refuse(new ApiError(409, "version_conflict", "Changed"));
    await done;
    expect(s.words()).toBe("from the other tab");
    // The editor opens again on the message as it is now: saved a second time, it goes over it.
    const latest = withRevisions(s.qc, ORG, [opened])[0] as Message;
    void s.save("hello", latest);
    await tick();
    expect(s.sent[1]?.version).toBe(at(4));
  });
});

describe("somebody else's edit", () => {
  test("its words go into the copies here; only the thread lists that say them are read again", () => {
    const s = setup([message("m"), message("other")]);
    const thread = (id: string, createdAt: string) => ({ id, channelId: CH, lastMessage: { createdAt } });
    s.qc.setQueryData(keys.channelThreads(ORG, CH, "all"), { threads: [thread("t", at(1))] });
    s.qc.setQueryData(keys.channelThreads(ORG, CH, "archived"), { threads: [thread("old", at(0))] });
    s.qc.setQueryData(keys.channelMembers(ORG, CH), []);
    const last = { id: "m", authorType: "person", authorId: "me", authorName: "Me", preview: "helo", createdAt: at(1) };
    s.qc.setQueryData(keys.channels(ORG), [{ id: CH, lastMessage: last }]);
    const other = s.now("other");
    const line = { preview: "hello", body: "hello", meta: null, mediaKind: null };
    reviseMessages(s.qc, ORG, revised(message("m", { body: "hello", editedAt: at(5) }), { line }));
    expect(s.words()).toBe("hello");
    expect(s.now("other")).toBe(other);
    expect(
      s.qc.getQueryData<{ lastMessage: { preview: string } }[]>(keys.channels(ORG))?.[0]?.lastMessage.preview,
    ).toBe("hello");
    expect(s.stale()).toEqual(["threads/channel/general/all"]);
  });

  test("one that changed other messages has the conversation's messages read; an older server's, the conversation", () => {
    const s = setup([message("m")]);
    s.qc.setQueryData(keys.channelMembers(ORG, CH), []);
    reviseMessages(s.qc, ORG, revised(message("m", { body: "hello", editedAt: at(5) }), { more: true }));
    expect(s.stale()).toEqual(["channel/general/messages"]);
    reviseMessages(s.qc, ORG, { type: "message.revised", channelId: CH });
    expect(s.stale().sort()).toEqual(["channel/general/members", "channel/general/messages"]);
  });
});
