import { expect, test } from "bun:test";
import {
  agentListOf,
  CHAT_TEXT_SIZES,
  channelActivity,
  chatLookOf,
  chatWidthOf,
  facesShown,
  firstUnreadId,
  listStyleOf,
  mentionQueue,
  mineOnRight,
  openAtOf,
  opensAtLastRead,
  phoneLookOf,
  textSizeOf,
  unreadMayBeginAbove,
  unreadThreadRootId,
} from "../src/lib/chat-look";

test("Tamanho do texto: five steps, smallest first, the middle one until the person picks", () => {
  expect(CHAT_TEXT_SIZES).toEqual(["xs", "sm", "md", "lg", "xl"]);
  expect(textSizeOf(undefined)).toBe("md");
  expect(textSizeOf({ dmStyle: "left" })).toBe("md");
  expect(textSizeOf({ textSize: "xs" })).toBe("xs");
});

test("the sidebar's list: detailed until the person picks", () => {
  expect(listStyleOf(undefined)).toBe("detailed");
  expect(listStyleOf({ textSize: "xs" })).toBe("detailed");
  expect(listStyleOf({ listStyle: "compact" })).toBe("compact");
});

test("the sidebar's agents: with the people in Mensagens diretas until the person moves them apart", () => {
  expect(agentListOf(undefined)).toBe("dms");
  expect(agentListOf({ listStyle: "compact" })).toBe("dms");
  expect(agentListOf({ agentList: "sections" })).toBe("sections");
});

test("the conversation takes the whole width until the person picks", () => {
  expect(chatWidthOf(undefined)).toBe("full");
  expect(chatWidthOf({ textSize: "xs" })).toBe("full");
  expect(chatWidthOf({ width: "medium" })).toBe("medium");
});

const said = (id: string, author: { type: "person" | "agent"; id: string }, createdAt: string) => ({
  id,
  author,
  createdAt,
});

test("whoever hasn't chosen: channels on the left, DMs in light bubbles", () => {
  expect(chatLookOf(undefined, false)).toEqual({ style: "left", tone: "light" });
  expect(chatLookOf({}, true)).toEqual({ style: "bubbles", tone: "light" });
});

test("on the phone a channel opens in bubbles too; the person's choice still wins on every device", () => {
  expect(chatLookOf(undefined, false, false, "phone")).toEqual({ style: "bubbles", tone: "light" });
  expect(chatLookOf({ channelStyle: "left" }, false, false, "phone")).toEqual({ style: "left", tone: "light" });
  expect(chatLookOf({}, true, false, "phone")).toEqual({ style: "bubbles", tone: "light" });
});

test("in a personal workspace every conversation opens in bubbles; a team's channels stay on the left (ADR 0159)", () => {
  expect(chatLookOf(undefined, false, true)).toEqual({ style: "bubbles", tone: "light" });
  expect(chatLookOf({}, true, true)).toEqual({ style: "bubbles", tone: "light" });
  expect(chatLookOf({}, false, false)).toEqual({ style: "left", tone: "light" });
});

test("the person's own choice wins over a personal workspace's default", () => {
  expect(chatLookOf({ channelStyle: "left", channelTone: "strong" }, false, true)).toEqual({
    style: "left",
    tone: "strong",
  });
  expect(chatLookOf({ dmStyle: "compact" }, true, true)).toEqual({ style: "compact", tone: "light" });
});

test("channels and DMs each keep their own choice", () => {
  const prefs = { channelStyle: "compact", dmStyle: "comfortable", channelTone: "strong" } as const;
  expect(chatLookOf(prefs, false)).toEqual({ style: "compact", tone: "strong" });
  expect(chatLookOf(prefs, true)).toEqual({ style: "comfortable", tone: "light" });
});

test("the ink is one more color to choose, never the one a person who hasn't chosen gets", () => {
  expect(chatLookOf({ dmTone: "ink" }, true)).toEqual({ style: "bubbles", tone: "ink" });
  expect(chatLookOf({ dmTone: "ink" }, false)).toEqual({ style: "left", tone: "light" });
});

test("the phone opens on the page look, in a channel and in a DM, and a look the person chose wins there too", () => {
  for (const dm of [false, true]) {
    expect(phoneLookOf(undefined, dm)).toEqual({ style: "comfortable", tone: "light" });
    expect(phoneLookOf({ textSize: "lg" }, dm)).toEqual({ style: "comfortable", tone: "light" });
  }
  const prefs = { channelStyle: "bubbles", channelTone: "strong", dmTone: "strong" } as const;
  expect(phoneLookOf(prefs, false)).toEqual({ style: "bubbles", tone: "strong" });
  expect(phoneLookOf(prefs, true)).toEqual({ style: "comfortable", tone: "strong" });
  expect(phoneLookOf({ dmStyle: "left" }, true)).toEqual({ style: "left", tone: "light" });
});

test("my rows stand apart only in the styles that keep the right side", () => {
  expect(["comfortable", "left", "bubbles", "compact"].map((s) => mineOnRight(s as never))).toEqual([
    true,
    false,
    true,
    false,
  ]);
});

test("a DM drops the other side's face where my rows keep the right side; channels and the other looks keep it", () => {
  const styles = ["comfortable", "left", "bubbles", "compact"] as const;
  expect(styles.map((s) => facesShown(s, true))).toEqual([false, true, false, true]);
  expect(styles.map((s) => facesShown(s, false))).toEqual([true, true, true, true]);
});

test("it opens at the last read message until the person picks the newest, and only with something unread", () => {
  expect(openAtOf(undefined)).toBe("read");
  expect(openAtOf({ dmStyle: "left" })).toBe("read");
  expect(openAtOf({ openAt: "latest" })).toBe("latest");
  expect(opensAtLastRead(undefined, 3)).toBe(true);
  expect(opensAtLastRead({}, 3)).toBe(true);
  expect(opensAtLastRead({ openAt: "read" }, 3)).toBe(true);
  // An explicit choice of the newest message stays theirs.
  expect(opensAtLastRead({ openAt: "latest" }, 3)).toBe(false);
  expect(opensAtLastRead(undefined, 0)).toBe(false);
  expect(opensAtLastRead({ openAt: "read" }, 0)).toBe(false);
});

test("the first unread message is past the read mark and not mine", () => {
  const list = [
    said("a", { type: "agent", id: "ada" }, "2026-11-05T10:00:00.000Z"),
    said("b", { type: "person", id: "me" }, "2026-11-05T11:00:00.000Z"),
    said("c", { type: "agent", id: "ada" }, "2026-11-05T12:00:00.000Z"),
  ];
  expect(firstUnreadId(list, "2026-11-05T10:30:00.000Z", "me")).toBe("c");
  expect(firstUnreadId(list, "2026-11-05T12:30:00.000Z", "me")).toBeNull();
  expect(firstUnreadId(list, null, "me")).toBe("a");
  // More may be unread above the oldest one here only when that one came after the last read.
  expect(unreadMayBeginAbove(list, "2026-11-05T10:30:00.000Z")).toBe(false);
  expect(unreadMayBeginAbove(list, "2026-11-01T10:30:00.000Z")).toBe(true);
  expect(unreadMayBeginAbove(list, null)).toBe(true);
  expect(unreadMayBeginAbove([], null)).toBe(false);
  // An answer to my own AI app is not unread for me, and is for anyone else.
  const forApp = list.map((m) => ({ ...m, meta: m.id === "a" ? { answersAppOf: "me" } : {} }));
  expect(firstUnreadId(forApp, null, "me")).toBe("c");
  expect(firstUnreadId(forApp, null, "bia")).toBe("a");
});

test("opened with an unread reply in a thread and nothing new at the end: the thread's root to bring into view", () => {
  const ada = { type: "agent" as const, id: "ada" };
  const me = { type: "person" as const, id: "me" };
  const list = [
    said("root", ada, "2026-11-01T10:00:00.000Z"),
    said("other", ada, "2026-11-02T10:00:00.000Z"),
    said("mine", me, "2026-11-05T10:00:00.000Z"),
  ];
  const thread = (id: string, author: typeof ada | typeof me, createdAt: string) => ({
    id,
    lastMessage: { author, excerpt: "", createdAt },
  });
  const read = "2026-11-05T11:00:00.000Z";
  // The latest reply since I read, when several threads have one.
  expect(
    unreadThreadRootId(
      list,
      [thread("root", ada, "2026-11-05T12:00:00.000Z"), thread("other", ada, "2026-11-05T13:00:00.000Z")],
      read,
      "me",
    ),
  ).toBe("other");
  // One with something for me before a later one with none.
  expect(
    unreadThreadRootId(
      list,
      [
        { ...thread("root", ada, "2026-11-05T12:00:00.000Z"), unread: 1 },
        { ...thread("other", ada, "2026-11-05T13:00:00.000Z"), unread: 0 },
      ],
      read,
      "me",
    ),
  ).toBe("root");
  // A reply before my read, my own reply, and a thread with no reply: nothing to bring.
  expect(unreadThreadRootId(list, [thread("root", ada, "2026-11-05T10:30:00.000Z")], read, "me")).toBeNull();
  expect(unreadThreadRootId(list, [thread("root", me, "2026-11-05T12:00:00.000Z")], read, "me")).toBeNull();
  expect(unreadThreadRootId(list, [{ id: "root", lastMessage: null }], read, "me")).toBeNull();
  // Something new in the conversation itself: the end has it.
  const withNew = [...list, said("new", ada, "2026-11-05T12:30:00.000Z")];
  expect(unreadThreadRootId(withNew, [thread("root", ada, "2026-11-05T12:00:00.000Z")], read, "me")).toBeNull();
  // A new reply under a root older than the latest page: the conversation opens at its end.
  expect(unreadThreadRootId(list, [thread("weeks-old", ada, "2026-11-05T12:00:00.000Z")], read, "me")).toBeNull();
  expect(
    unreadThreadRootId(
      list,
      [thread("weeks-old", ada, "2026-11-05T13:00:00.000Z"), thread("root", ada, "2026-11-05T12:00:00.000Z")],
      read,
      "me",
    ),
  ).toBe("root");
});

test("direct mentions in an old thread outrank a newer reply and preserve individual targets", () => {
  const a = {
    id: "old",
    lastActivityAt: "2026-10-02",
    firstUnreadId: "general",
    unread: 40,
    unreadMentionIds: ["x", "y", "z"],
    lastMessage: null,
  };
  const b = { ...a, id: "recent", lastActivityAt: "2026-10-03", unreadMentionIds: [], firstUnreadId: "other" };
  expect(unreadThreadRootId([], [b, a], null, "me")).toBe("old");
  const result = channelActivity([a, b], [], "me", null);
  expect(result.mentions.map((x) => x.messageId)).toEqual(["x", "y", "z"]);
  expect(result.updated.map((x) => x.id)).toEqual(["recent", "old"]);
});

test("opening a thread keeps other targets until the parent disappears", () => {
  const pending = ["two", "three"].map((messageId) => ({ threadId: "a", messageId }));
  const seen = new Set(["one"]);
  expect(mentionQueue(pending, [], [{ id: "a" }], seen)).toEqual(pending);
  expect(mentionQueue(pending, [], [], seen)).toEqual([]);
  expect(mentionQueue(pending, [...pending, { messageId: "one", threadId: "a" }], [{ id: "a" }], seen)).toEqual(
    pending,
  );
});
