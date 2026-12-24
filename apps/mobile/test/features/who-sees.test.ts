import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  adminHiddenCount,
  browsableChannels,
  hiddenAsAdmin,
  hidesAdminChannels,
} from "@agenteschat/client/lib/channel-access";
import { audienceKind, audienceOfKind, pickedOf, wikiAudienceOf } from "@agenteschat/client/lib/who-sees";
import { buildConversations } from "../../src/features/chats/logic";
import { audienceReady, initialTaskAudience } from "../../src/features/issues/pick";
import { chatScreenSource } from "./chat-screen-source";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("Quem vê on the phone", () => {
  test("a new task and the task's sheet reach the same options; the task shows when it's limited", () => {
    // The new task's choice is made on the pushed picker, written back as each option is tapped.
    const form = src("features/issues/NewIssueForm.tsx");
    expect(form).toContain("initialTaskAudience(!!target, meId)");
    expect(initialTaskAudience(false, "me")).toEqual({ mode: "everyone" });
    expect(initialTaskAudience(true, "me")).toEqual({ mode: "people", userIds: ["me"] });
    expect(audienceReady(initialTaskAudience(true, undefined))).toBe(false);
    expect(form).toContain('pickOn({ what: "sees", value: audience, apply: setAudience })');
    expect(src("features/issues/TaskPickScreen.tsx")).toContain("<WhoSeesRows draft={draft} />");
    const screen = src("features/issues/IssueScreen.tsx");
    expect(src("features/issues/pickers.ts")).toContain('pathname: "/who-sees"');
    expect(screen).toContain('i.audience?.mode === "people"');
    expect(audienceOfKind("me", [], "me")).toEqual({ mode: "people", userIds: ["me"] });
    expect(audienceKind({ mode: "people", userIds: ["me", "ana"] }, "me")).toBe("people");
  });

  test("a wiki page's menu opens it; an agent's receipt says nothing of it (the task's screen does)", () => {
    expect(src("features/wiki/WikiScreen.tsx")).toContain('pathname: "/who-sees", params: { slug: p.slug }');
    expect(src("features/chat/Receipts.tsx")).not.toContain("/who-sees");
    expect(src("features/chat/Receipts.tsx")).not.toContain("whoSees.");
  });
});

describe("an administrator's channels on the phone", () => {
  test("a channel they aren't in stays off the conversations and waits at the end of the home", () => {
    const rows = buildConversations({
      channels: [{ id: "c", name: "diretoria", isMember: false, seenAsAdmin: true }] as never,
      dms: [],
      threads: [],
    });
    expect(rows).toEqual([]);
    expect(src("features/chats/ChatsScreen.tsx")).toContain("c.seenAsAdmin");
  });

  test("they read it before joining, and Entrar stays where the composer goes", () => {
    const chat = chatScreenSource();
    expect(chat).toContain("const readable = member || admin;");
    expect(chat).toContain('"channel.adminReading"');
  });
});

describe("Hide private channels I'm not in, on the phone (ADR 0151 addendum of 2026-12-14)", () => {
  const prefs = { hideAdminChannels: true };
  const channels = [
    { id: "a", seenAsAdmin: true },
    { id: "m", seenAsAdmin: false },
    { id: "r", seenAsAdmin: false },
  ];

  test("on, only the channels seen as an administrator go; a picker's own stays; off, all of them", () => {
    expect(browsableChannels(channels, prefs).map((c) => c.id)).toEqual(["m", "r"]);
    expect(browsableChannels(channels, prefs, ["a"]).map((c) => c.id)).toEqual(["a", "m", "r"]);
    expect(browsableChannels(channels, {}).map((c) => c.id)).toEqual(["a", "m", "r"]);
    expect(adminHiddenCount(channels, prefs)).toBe(1);
    expect(adminHiddenCount(channels, undefined)).toBe(0);
    expect(hiddenAsAdmin({ seenAsAdmin: true }, prefs)).toBe(true);
    expect(hiddenAsAdmin({ seenAsAdmin: false }, prefs)).toBe(false);
    expect(hidesAdminChannels(null)).toBe(false);
  });

  test("the home hides them, its section's hold turns it on, the hint turns it off", () => {
    const home = src("features/chats/ChatsScreen.tsx");
    expect(home).toContain("const others = hideAdmin ? [] :");
    expect(home).toContain("onPress: () => setPrefs.mutate({ hideAdminChannels: true })");
    expect(home).toContain('t("shell.hiddenChannels", { count: hiddenAdmin })');
    expect(home).toContain("onPress={() => setPrefs.mutate({ hideAdminChannels: false })}");
  });

  test("Personalizar Conversas has the switch; # and routines leave them out; a link says so and goes back", () => {
    const layout = src("features/me/HomeLayoutPage.tsx");
    expect(layout).toContain('label={t("shell.hideAdminChannels")}');
    expect(layout).toContain("toggle={hideAdmin}");
    expect(src("features/chat/ChannelPicker.tsx")).toContain("useBrowsableChannels(useOrgId())");
    expect(src("features/routines/RoutineForm.tsx")).toContain("useBrowsableChannels(orgId,");
    const dock = src("features/chat/screen/ChatDock.tsx");
    expect(dock).toContain('t(hiddenHere ? "channel.adminHidden" : "channel.adminReading")');
    expect(dock).toContain('label={t("channel.adminHiddenBack")} onPress={() => goBack()}');
  });
});

test("a list starts as it is, and only me on a page leaves its roles out", () => {
  expect([...pickedOf({ mode: "people", userIds: ["ana"] }, "me")]).toEqual(["ana"]);
  expect([...pickedOf({ mode: "everyone" }, "me")]).toEqual(["me"]);
  expect(wikiAudienceOf({ mode: "everyone" }, ["r"], "everyone")).toBeNull();
  expect(wikiAudienceOf({ mode: "people", userIds: ["me"] }, ["r"], "me")).toEqual({ roleIds: [], userIds: ["me"] });
  expect(wikiAudienceOf({ mode: "people", userIds: ["me"] }, ["r"], "people")).toEqual({
    roleIds: ["r"],
    userIds: ["me"],
  });
});
