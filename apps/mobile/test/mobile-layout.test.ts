import { expect, test } from "bun:test";
import { holdForStart, initialPage, move, parsePreferences, sections, tabs } from "../src/features/workspace/layout";

test("mobile defaults, invalid preferences and stable reorder", () => {
  expect(parsePreferences(null)).toEqual({
    tabs: [...tabs],
    sections: [...sections],
    start: "chats",
    hidden: ["attention", "recent", "brief"],
  });
  expect(parsePreferences('{"hidden":[]}').hidden).toEqual(["brief"]);
  const loaded = parsePreferences('{"tabs":["agents","invalid","agents"],"hidden":["working"],"start":"__proto__"}');
  expect(loaded.tabs).toEqual(["agents", "home", "chats", "activity", "more"]);
  expect(move(loaded.tabs, 0, 1)[0]).toEqual("home");
  expect(loaded.hidden).toEqual(["working", "brief"]);
  expect(loaded.start).toEqual("chats");
});
test("never redirect a notification or deep link, or restore specific customer content", () => {
  expect(initialPage("home", null, "/chat/abc", false)).toBeNull();
  expect(initialPage("home", null, "/", true)).toBeNull();
  expect(initialPage("last", "/chat/abc", "/", false)).toBeNull();
  expect(initialPage("last", "/dashboards", "/", false)).toBe("/dashboards");
  expect(initialPage("chats", null, "/", false)).toBeNull();
});

test("hiding Home retains tab order and can't leave a hidden start page", () => {
  expect(parsePreferences('{"hideHome":true,"start":"home"}')).toEqual({ ...parsePreferences(null), hideHome: true });
  expect(parsePreferences('{"start":"threads"}').start).toBe("activity");
});

test("resolve the chosen tab before revealing the navigator, once per cold start", () => {
  for (const tab of tabs) {
    const target = tab === "chats" ? null : (`/${tab}` as const);
    expect(initialPage(tab, null, "/", false)).toBe(target);
    expect(initialPage("last", `/${tab}`, "/", false)).toBe(target);
    expect(initialPage(tab, null, "/", true)).toBeNull();
    expect(initialPage(tab, null, "/activity", false)).toBeNull();
  }
});

test("only hold the splash until the chosen tab opens, preserving external navigation and later tab changes", () => {
  expect(holdForStart("activity", null, "/", true, false, false)).toBe(true);
  expect(holdForStart("last", "/activity", "/", true, false, false)).toBe(true);
  expect(holdForStart("activity", null, "/activity", true, false, false)).toBe(false);
  expect(holdForStart("activity", null, "/chat/abc", true, false, false)).toBe(false);
  expect(holdForStart("activity", null, "/", true, true, false)).toBe(false);
  expect(holdForStart("activity", null, "/", false, false, false)).toBe(false);
  expect(holdForStart("activity", null, "/", true, false, true)).toBe(false);
  expect(holdForStart("chats", null, "/", true, false, false)).toBe(false);
});
