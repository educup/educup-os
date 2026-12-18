import { expect, test } from "bun:test";
import { quickReply } from "@agenteschat/client/lib/notifications";
import { inboxAccess, inboxInline, prepareReply } from "../../src/features/activity/inbox-reply";
import { notification } from "./fixtures";

const target = { kind: "message", channelId: "room", threadId: "thread" } as const;
const file = { name: "notes.pdf", uri: "file:///notes.pdf", type: "application/pdf" };

test("an inbox preview uses chat emphasis without making the row's content actionable", () => {
  const spans = inboxInline("Ready **now** `**code**` [site](https://example.com) @ada #general", String);
  expect(spans).toContainEqual({ kind: "bold", text: "now" });
  expect(spans).toContainEqual({ kind: "code", text: "**code**" });
  expect(spans.every((s) => ["code", "text", "bold", "italic"].includes(s.kind))).toBe(true);
  expect(spans.map((s) => s.text).join("")).toBe("Ready now **code** site @ada #general", String);
});

test("a document by itself and a document with text keep the scope of the notification", async () => {
  for (const threadId of ["thread", null]) {
    const to = { ...target, threadId };
    const result = await prepareReply(to, threadId ? " " : " hello ", [{ ...file }], async (picked, scope) => {
      expect(picked.name).toBe("notes.pdf");
      expect(scope).toEqual(threadId ? { channelId: "room", threadId } : { channelId: "room" });
      return { id: "doc" };
    });
    expect(result).toEqual({ target: to, text: threadId ? "" : "hello", attachments: ["doc"] });
  }
});

test("read-only and non-chat targets never upload, and empty replies stay local", async () => {
  const upload = async () => {
    throw new Error("unexpected upload");
  };
  expect(await prepareReply(null, "hello", [file], upload)).toBeNull();
  expect(await prepareReply({ kind: "issue", issueId: "i" }, "hello", [file], upload)).toBeNull();
  expect(await prepareReply({ kind: "question", questionId: "q" }, "hello", [file], upload)).toBeNull();
  expect(await prepareReply(target, " ", [], upload)).toBeNull();
  expect(await prepareReply(target, "text", [], upload)).toEqual({ target, text: "text" });
});

test("a refused upload cannot send a partial reply and retry keeps successful uploads", async () => {
  const files = [{ ...file }, { ...file, name: "other.pdf" }];
  const calls: string[] = [];
  const uploaded = new WeakMap<typeof file, string>();
  const upload = async (picked: typeof file) => {
    calls.push(picked.name);
    if (calls.length === 2) throw new Error("forbidden");
    return { id: picked.name };
  };
  await expect(prepareReply(target, "hello", files, upload, uploaded)).rejects.toThrow("forbidden");
  expect((await prepareReply(target, "hello", files, upload, uploaded))?.attachments).toEqual([
    "notes.pdf",
    "other.pdf",
  ]);
  expect(calls).toEqual(["notes.pdf", "other.pdf", "other.pdf"]);
});

test("only a matching writable membership enables attachments, including in a thread", () => {
  const room = { id: "room", isMember: true };
  expect(inboxAccess(target, [room], true)).toEqual({ readOnly: false, canAttach: true });
  expect(inboxAccess(target, [room], false)).toEqual({ readOnly: false, canAttach: false });
  for (const unavailable of [
    { ...room, isMember: false },
    { ...room, can: { post: false } },
  ]) {
    expect(inboxAccess(target, [unavailable], true)).toEqual({ readOnly: true, canAttach: false });
  }
  expect(inboxAccess(null, [room], true).canAttach).toBe(false);
  expect(inboxAccess(target, undefined, true).canAttach).toBe(false);
  expect(inboxAccess(target, [{ ...room, id: "other" }], true).canAttach).toBe(false);
});

test("workspace deletion prevents a pending chat reply from uploading even with channel and upload access", async () => {
  const notice = notification({ id: "n", kind: "thread_reply", source: { channelId: "room", threadId: "thread" } });
  const rooms = [{ id: "room", isMember: true, can: { post: true } }];
  expect(quickReply(notice, false).target).toEqual(target);
  const deleting = quickReply(notice, true);
  expect(deleting.readOnly).toBe(true);
  expect(inboxAccess(deleting.target, rooms, true).canAttach).toBe(false);
  const result = await prepareReply(deleting.target, "draft", [file], async () => {
    throw new Error("must not upload");
  });
  expect(result).toBeNull();
});

test("compact previews summarize chat tables without exposing markup or active links", () => {
  const spans = inboxInline(
    "**Report**\n\n| State | [Status](https://example.org) |\n| --- | --- |\n| Virginia | Ready |\n| Oregon | Done |",
    (count) => `${count} rows`,
  );
  expect(spans.map((s) => s.text).join("")).toBe("Report\nState · Status · 2 rows");
  expect(spans.every((s) => s.kind === "text" || s.kind === "bold")).toBe(true);
  expect(inboxInline("A | B", String)).toEqual([{ kind: "text", text: "A | B" }]);
  expect(
    inboxInline("1. Start\n2. Finish", String)
      .map((s) => s.text)
      .join(""),
  ).toBe("1. Start\n2. Finish");
});
