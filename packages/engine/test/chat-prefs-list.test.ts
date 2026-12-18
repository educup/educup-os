import { expect, test } from "bun:test";
import { CHAT_AGENT_LISTS, CHAT_LIST_STYLES, chatPrefsOf } from "../src";

test("the sidebar's list style is kept when known, dropped when not", () => {
  expect(CHAT_LIST_STYLES).toEqual(["detailed", "compact"]);
  expect(chatPrefsOf({ listStyle: "compact", textSize: "lg" })).toEqual({ listStyle: "compact", textSize: "lg" });
  expect(chatPrefsOf({ listStyle: "huge" })).toEqual({});
});

test("where the sidebar lists agents is kept when known, dropped when not", () => {
  expect(CHAT_AGENT_LISTS).toEqual(["dms", "sections"]);
  expect(chatPrefsOf({ agentList: "sections" })).toEqual({ agentList: "sections" });
  expect(chatPrefsOf({ agentList: "sideways" })).toEqual({});
});

test("the channel mode is scoped to a valid channel key and a known view", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  expect(
    chatPrefsOf({
      channelViews: { [id]: "messages", bad: "conversations", "00000000-0000-4000-8000-000000000002": "bad" },
    }),
  ).toEqual({ channelViews: { [id]: "messages" } });
});

test("GitHub bookmarks preserve distinct link positions and revisions without URLs or preview text", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const common = { messageId: id, channelId: id, threadId: null, savedAt: "2026-03-12T00:00:00.000Z" };
  const second = { ...common, link: 2, revision: common.savedAt };
  expect(
    chatPrefsOf({ githubBookmarks: [common, { ...second, url: "private", title: "secret" }, { ...common, link: 33 }] })
      .githubBookmarks,
  ).toEqual([common, second]);
});
