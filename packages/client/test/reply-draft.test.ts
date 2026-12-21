import { expect, test } from "bun:test";
import type { Message, ThreadInfo } from "../src/api/types";
import { threadReplyTarget } from "../src/lib/reply";
import { replyDraftKey } from "../src/lib/reply-draft";
import { threadStarted } from "../src/lib/threads";

const said = (author: Message["author"]) => ({ id: "m-1", channelId: "c-1", threadId: null, author }) as Message;

test("a thread opens answering only an agent that direct replies wake", () => {
  const agents = new Map([
    ["ada", { wakeOnReply: true }],
    ["theo", { wakeOnReply: false }],
  ]);
  const of = (author: Message["author"]) => threadReplyTarget(said(author), (id) => agents.get(id))?.author.id ?? null;
  expect(of({ type: "agent", id: "ada" })).toBe("ada");
  expect(of({ type: "agent", id: "theo" })).toBeNull();
  expect(of({ type: "agent", id: "gone" })).toBeNull();
  expect(of({ type: "person", id: "ada" })).toBeNull();
});

test("what a composer answers is one person's, in one conversation", () => {
  expect(replyDraftKey("u-1", "c-1")).toBe(replyDraftKey("u-1", "c-1", null));
  const keys = [replyDraftKey("u-1", "c-1"), replyDraftKey("u-2", "c-1"), replyDraftKey("u-1", "c-1", "m-1")];
  expect(new Set(keys).size).toBe(3);
});

test("a thread is there to open once it holds replies, a mission or a range, until it is archived", () => {
  const thread = (over: Partial<ThreadInfo>) =>
    threadStarted({ state: "open", replyCount: 0, mission: null, context: null, ...over } as ThreadInfo);
  expect(thread({})).toBe(false);
  expect(thread({ replyCount: 1 })).toBe(true);
  expect(thread({ state: "closed", replyCount: 1 })).toBe(true);
  expect(thread({ mission: {} as ThreadInfo["mission"] })).toBe(true);
  expect(thread({ context: {} as ThreadInfo["context"] })).toBe(true);
  expect(thread({ state: "archived", replyCount: 3 })).toBe(false);
});
