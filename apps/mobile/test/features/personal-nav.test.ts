import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";
import { workRows } from "../../src/features/me/logic";

// A personal workspace on the phone (ADR 0159): the same screens and data, only what is in sight and its words change.
const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the tabs of a personal workspace", () => {
  test("the same five as a team's: no tab is hidden by the mode, and Threads is pushed from Inbox in both", () => {
    const tabs = read("app/(app)/(main)/(tabs)/_layout.tsx");
    expect(tabs).not.toContain("teamOnly");
    // Home can be hidden explicitly in either workspace.
    expect(read("src/features/tabs/SystemTabBar.tsx")).toContain('hidden={tab.name === "home" && !!hideHome}');
    expect(tabs).not.toContain("isPersonal");
    // Preserve pushed deep links while Inbox renders its thread management inline.
    const route = read("app/(app)/(main)/conversations/[kind].tsx");
    expect(route).toContain('if (kind === "threads") return <ThreadsScreen />;');
    expect(route).not.toContain("isPersonal");
    expect(read("src/features/chats/ThreadsScreen.tsx")).toContain("<PushedLargeTitle");
    const me = read("src/features/me/MeScreen.tsx");
    expect(read("src/features/activity/ActivityScreen.tsx")).not.toContain('router.push("/conversations/threads")');
    expect(me).not.toContain("/conversations/threads");
  });

  test("the bar's mark is the person's own photo, and its label names no workspace", () => {
    const header = read("src/features/shared/tabHeader.tsx");
    expect(header).toContain('<PersonAvatar name={face.name || "?"} size={PHOTO} photo={face.photo} />');
    expect(header).toContain('accessibilityLabel={t("mobile.me.title")}');
  });
});

describe("Conversas in a personal workspace", () => {
  test("a quiet #general stays out of Recentes and its See all while the person is alone", () => {
    const chats = read("src/features/chats/ChatsScreen.tsx");
    expect(chats).toContain("recentRows(withoutQuietGeneral(pinned.rows, hideGeneral))");
    expect(chats).toContain("isPersonal(org) && ![...memberById.keys()].some((id) => id !== meId)");
    const list = read("src/features/chats/ConversationListScreen.tsx");
    expect(list).toContain("withoutQuietGeneral(rightHandPin(list.rows, rightHandOf(dir.agents)).rows, hideGeneral)");
    expect(list).toContain("recentRows(all)");
  });
});

describe("You in a personal workspace", () => {
  const me = read("src/features/me/MeScreen.tsx");

  test("no workspace name after the handle, and its own words under the workspace", () => {
    expect(me).toContain("personal ? null : org.org?.name]");
    expect(me).toContain("t(modeKey(org.org, `mobile.me.role.");
    expect(me).toContain("<WorkspaceMark org={org.org} size={ROW_TILE} />");
  });

  test("Work leads with Routines and ends with Team, then the archived channels", () => {
    expect(workRows(true)).toEqual([
      "routines",
      "calendar",
      "issues",
      "missions",
      "code",
      "store",
      "support",
      "skills",
      "wiki",
      "dashboards",
      "memory",
      "team",
      "archived",
    ]);
  });

  test("a team's Work starts with tasks, then Routines and Calendar", () => {
    expect(workRows(false)).toEqual([
      "issues",
      "missions",
      "routines",
      "calendar",
      "members",
      "store",
      "support",
      "skills",
      "code",
      "wiki",
      "dashboards",
      "memory",
      "archived",
    ]);
  });

  test("Work opens the team, members, store, skills and coding screens", () => {
    // The Drive is a tab: no row of its own in You.
    expect(me).not.toContain('open("/drive")');
    expect(me).toContain('onPress={() => open("/team")}');
    // Members (a team's: Android has no places menu to list them), the app store and Skills in the work too, the
    // screens Settings opens (Skills for who may read the workspace). The store leads to Apps, what is connected.
    expect(me).toContain('onPress={() => open("/me/members")}');
    expect(me).toContain('onPress={() => open("/connectors/store")}');
    expect(me).toContain('skills: can(org.org, "read") ? (');
    expect(me).toContain('onPress={() => open("/settings/skills")}');
    // Código (ADR 0215): the sessions, pushed as their own screen.
    expect(me).toContain('onPress={() => open("/coding")}');
  });

  test("Agents' Team row stays a team's: a personal workspace has it in You › Work", () => {
    const agents = read("src/features/agents/AgentsScreen.tsx");
    expect(agents).toMatch(
      /\{total > 0 && !isPersonal\(org\) && !filtering \? \(\s*<LandRow[^>]*>\s*<TeamEntry divider=\{showsManager\} \/>/,
    );
  });

  test("a personal workspace in the lists wears your face and says whose it is", () => {
    const pages = read("src/features/me/WorkspacesPages.tsx");
    expect(read("src/features/me/workspaces-logic.ts")).toContain('isPersonal(o) && o.role === "owner"');
    expect(pages).toContain("if (isMine(org)) return group && !group.current ? <MeThere");
    // From the place it is listed under: a server, or one of its accounts (ADR 0183).
    expect(pages).toContain("<WorkspaceMark org={o} group={g} />");
    expect(pages).toContain("label={workspaceLabel(o, g.orgs, meIn(g, face.name))}");
    expect(pages).toContain("sub={notes.get(o.id) ?? t(modeKey(o, `mobile.me.role.");
    for (const tree of [featureKeysEn, featureKeysPtBR]) {
      expect(typeof tree.me.role.ownerPersonal).toBe("string");
      expect(typeof tree.me.role.memberPersonal).toBe("string");
    }
  });
});
