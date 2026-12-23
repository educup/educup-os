import { describe, expect, test } from "bun:test";
import { createSnapshot, keys, type Message } from "@agenteschat/client";
import { unreadMayBeginAbove } from "@agenteschat/client/lib/chat-look";
import { QueryClient } from "@tanstack/react-query";
import { openingStep, type Row, unreadKey } from "../../src/features/chat/screen/rows";
import { message } from "./fixtures";

/*
 * A conversation reopened from the copy this phone saved (`createSnapshot`, its newest 50 messages) with more unread than
 * the copy holds: the screen draws the copy at once and reads the page whole beside it.
 */

const READ = "2026-12-01T10:00:00.000Z";
const said = (i: number, author: Message["author"]): Message =>
  message({ id: `m${i}`, author, createdAt: new Date(Date.parse(READ) + (i + 1) * 60_000).toISOString() });
const theirs = { type: "agent", id: "a1" } as const;
const mine = { type: "person", id: "me" } as const;

/** What the phone has of `messages` once closed and opened again: saved, then put in a new cache. */
async function reopened(messages: Message[]): Promise<Message[]> {
  const chats = new Map<string, string>();
  const shell = new Map<string, string>();
  const storage = {
    read: async () => shell.get("shell") ?? null,
    write: async (value: string) => void shell.set("shell", value),
    remove: async () => shell.clear(),
    chats: {
      readNow: (chat: string) => chats.get(chat) ?? null,
      write: async (chat: string, value: string) => void chats.set(chat, value),
      remove: async (chat: string) => void chats.delete(chat),
    },
  };
  const me = { user: { id: "me" }, organizations: [] };
  const before = new QueryClient();
  before.setQueryData(keys.me, me);
  before.setQueryData(keys.messages("o", "c"), messages);
  await createSnapshot(before, storage, { revalidate: "stale" }).flush();
  const after = new QueryClient();
  const snapshot = createSnapshot(after, storage, { revalidate: "stale" });
  await snapshot.restore();
  snapshot.hydrateChat("o", "c");
  return after.getQueryData<Message[]>(keys.messages("o", "c")) ?? [];
}

const rowsOf = (list: Message[]): Row[] =>
  list.map((m) => ({ kind: "message", key: `row-${m.id}`, message: m, grouped: false }));

/** The screen's passes over the pages it gets, as `useListPlacement` makes them: where the line ends up. */
function lineAfter(pages: { list: Message[]; reading: boolean }[], at: string | null = READ) {
  let put: string | null = null;
  for (const { list, reading } of pages) {
    const key = unreadKey(rowsOf(list), list, { at }, "me");
    const step = openingStep({ key, put, reading, above: unreadMayBeginAbove(list, at) });
    if (step.to === "line") put = key;
    if (step.done) break;
  }
  return put;
}

describe("the line of what is new, in a conversation reopened from the saved copy", () => {
  test("100 unread, 50 in the copy: it ends before the first unread one, not the copy's first", async () => {
    const all = Array.from({ length: 100 }, (_, i) => said(i, theirs));
    const copy = await reopened(all);
    expect(copy.map((m) => m.id)).toEqual(all.slice(50).map((m) => m.id));
    expect(
      lineAfter([
        { list: copy, reading: true },
        { list: all, reading: false },
      ]),
    ).toBe("row-m0");
  });

  test("so it does when the copy starts with a message of mine, as a conversation with an agent does", async () => {
    const all = Array.from({ length: 100 }, (_, i) => said(i, i % 2 === 0 ? mine : theirs));
    const copy = await reopened(all);
    expect(copy[0]?.author).toEqual(mine);
    expect(
      lineAfter([
        { list: copy, reading: true },
        { list: all, reading: false },
      ]),
    ).toBe("row-m1");
  });

  test("a copy that holds what was read last settles at once, and one with nothing new waits for the page", async () => {
    const all = Array.from({ length: 100 }, (_, i) => said(i, theirs));
    const copy = await reopened(all);
    const at = all[79]?.createdAt ?? null;
    const key = unreadKey(rowsOf(copy), copy, { at }, "me");
    expect(key).toBe("row-m80");
    expect(openingStep({ key, put: null, reading: true, above: unreadMayBeginAbove(copy, at) })).toEqual({
      to: "line",
      done: true,
    });
    expect(openingStep({ key: null, put: null, reading: true, above: false })).toEqual({ to: "wait", done: false });
    expect(openingStep({ key: null, put: null, reading: false, above: false })).toEqual({ to: "end", done: true });
  });

  test("all of it unread: the line stays as the page lands, moved for nothing; with no network it settles there", async () => {
    const all = Array.from({ length: 20 }, (_, i) => said(i, theirs));
    const copy = await reopened(all);
    const step = { key: "row-m0", above: unreadMayBeginAbove(copy, null) };
    expect(openingStep({ ...step, put: null, reading: true })).toEqual({ to: "line", done: false });
    expect(openingStep({ ...step, put: "row-m0", reading: true })).toEqual({ to: "stay", done: false });
    expect(openingStep({ ...step, put: "row-m0", reading: false })).toEqual({ to: "stay", done: true });
    expect(openingStep({ ...step, put: null, reading: false })).toEqual({ to: "line", done: true });
  });
});
