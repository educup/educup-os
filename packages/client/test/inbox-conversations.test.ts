import { expect, test } from "bun:test";
import type { AppNotification } from "../src/api/types";
import { inboxConversations } from "../src/lib/notifications";

function notice(id: string, kind: AppNotification["kind"], threadId = "thread"): AppNotification {
  return {
    id,
    kind,
    source: { threadId, messageId: id, channelId: "channel" },
    latest: {},
    count: 1,
    actors: [],
    waiting: kind === "approval" || kind === "agent_question",
    readAt: null,
    doneAt: null,
    snoozedUntil: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
}

test("one row for hundreds of events across pages, with every pending decision reachable", () => {
  const items = Array.from({ length: 400 }, (_, i) => notice(String(i), "thread_reply"));
  const mentions = ["one", "two", "three"].map((id) => notice(id, "mention"));
  const list = [...items, ...mentions];
  expect(inboxConversations(list).heads.map((n) => n.source.messageId)).toEqual(["one"]);
  const { heads, related } = inboxConversations([
    ...list,
    ...list,
    notice("a", "approval"),
    notice("b", "approval"),
    notice("q", "agent_question"),
  ]);
  expect(heads.map((n) => n.id)).toEqual(["a"]);
  expect(related.get("a")).toHaveLength(405);
  expect(
    related
      .get("a")
      ?.slice(0, 2)
      .map((n) => n.id),
  ).toEqual(["b", "q"]);
});
test("unrelated notices and different threads never collapse into the main channel", () => {
  const rows = [
    notice("a", "mention"),
    notice("b", "mention", "other"),
    notice("c", "mention", ""),
    ...["1", "2"].map((id) => ({ ...notice(id, "new_sign_in"), source: {} })),
  ];
  expect(inboxConversations(rows).heads).toHaveLength(5);
});
