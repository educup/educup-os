import { describe, expect, test } from "bun:test";
import {
  inSidebarList,
  knownToolOrder,
  PERSONAL_SIDEBAR_ITEMS,
  PERSONAL_SIDEBAR_SECTIONS,
  SIDEBAR_ITEMS,
  SIDEBAR_SECTIONS,
  sidebarDefaults,
  sidebarItemOrder,
  sidebarPlace,
  sidebarSections,
  withSidebarPlace,
} from "../src/lib/sidebar-items";

/** What a person who never moved anything sees in the list, by mode (nothing waiting). */
const inSight = (personal: boolean) =>
  sidebarItemOrder(personal).filter((id) => inSidebarList(sidebarPlace({}, id, personal), 0));

describe("the sidebar's defaults by the workspace's mode (ADR 0159)", () => {
  test("a team's: the default when no mode is given, the inbox always in sight (ADR 0218)", () => {
    expect(sidebarSections()).toEqual(SIDEBAR_SECTIONS);
    expect(sidebarItemOrder()).toEqual(SIDEBAR_ITEMS);
    // Início first and the app store after the other tools in sight, where their fixed rows sat before they were tools.
    expect(inSight(false)).toEqual([
      "home",
      "waiting",
      "support",
      "apps",
      "threads",
      "agents",
      "issues",
      "missions",
      "drive",
      "team",
      "appStore",
    ]);
    expect(sidebarPlace(undefined, "issues")).toBe("always");
  });

  test("personal: inbox, available workspace tools, agents and the store stay visible", () => {
    // The app store's row stays under the tools in sight; Início stays in More, which it headed.
    expect(inSight(true)).toEqual(["waiting", "support", "apps", "agents", "appStore"]);
    expect(sidebarPlace({}, "home", true)).toBe("more");
    expect(sidebarItemOrder(true)[0]).toBe("home");
    expect(sidebarItemOrder(true).at(-1)).toBe("appStore");
    expect(sidebarDefaults(true).waiting).toBe("always");
    expect(inSidebarList(sidebarPlace({}, "waiting", true), 2)).toBe(true);
    // Both histories belong to the inbox.
    for (const personal of [true, false]) {
      expect(Object.keys(sidebarDefaults(personal))).not.toContain("approvals");
      expect(Object.keys(sidebarDefaults(personal))).not.toContain("proposals");
    }
    for (const id of [
      "routines",
      "drive",
      "calendar",
      "issues",
      "missions",
      "threads",
      "team",
      "skills",
      "wiki",
      "dashboards",
      "taskManager",
    ] as const)
      expect(sidebarPlace({}, id, true)).toBe("more");
  });

  test("personal: the agents before the group conversations, every section and tool once", () => {
    expect(sidebarSections(true)).toEqual(["tools", "agents", "channels", "people"]);
    expect([...PERSONAL_SIDEBAR_SECTIONS].sort()).toEqual([...SIDEBAR_SECTIONS].sort());
    expect([...PERSONAL_SIDEBAR_ITEMS].sort()).toEqual([...SIDEBAR_ITEMS].sort());
    expect(sidebarItemOrder(true).indexOf("routines")).toBeLessThan(sidebarItemOrder(true).indexOf("drive"));
  });

  test("the person's own choice wins in both modes", () => {
    expect(sidebarPlace({ issues: "always" }, "issues", true)).toBe("always");
    expect(sidebarPlace({ drive: "always" }, "drive", true)).toBe("always");
    expect(sidebarPlace({ team: "more" }, "team")).toBe("more");
  });

  test("a tool put back where the mode has it is no choice: dropped, so it follows the mode from then on", () => {
    expect(withSidebarPlace({ issues: "always" }, "issues", "more", true)).toEqual({});
    expect(withSidebarPlace({}, "issues", "always", true)).toEqual({ issues: "always" });
    // The same place is a team's default: there it would be dropped.
    expect(withSidebarPlace({}, "issues", "always")).toEqual({});
    expect(withSidebarPlace({}, "routines", "more", true)).toEqual({});
    expect(withSidebarPlace({}, "routines", "always", true)).toEqual({ routines: "always" });
  });

  test("a saved order keeps its tools; the ones it lacks go back in their default place", () => {
    expect(knownToolOrder([], true)).toEqual([...PERSONAL_SIDEBAR_ITEMS]);
    expect(knownToolOrder([])).toEqual([...SIDEBAR_ITEMS]);
    // A tool the saved order lacks goes back in its default place: right after the one it follows in the mode's order.
    expect(knownToolOrder(["wiki"], true).slice(0, 6)).toEqual([
      "home",
      "waiting",
      "support",
      "apps",
      "agents",
      "routines",
    ]);
    expect(knownToolOrder(["wiki"], true).indexOf("wiki")).toBe(PERSONAL_SIDEBAR_ITEMS.indexOf("wiki"));
  });

  test("an order saved before Início and the app store were tools shows them where their fixed rows were", () => {
    // A team's order from before: Drive moved up. Início goes first (it follows none), the app store after the task
    // manager, the tool it follows by default, so after every tool in sight.
    const before = ["drive", "waiting", "threads", "agents", "issues", "wiki", "routines", "calendar", "team"] as const;
    const saved = [...before, "skills", "dashboards", "code", "taskManager"] as const;
    // Newly available tools follow Inbox and Missions follows Tasks.
    const now = saved.flatMap<(typeof SIDEBAR_ITEMS)[number]>((id) =>
      id === "waiting" ? [id, "support", "apps"] : id === "issues" ? [id, "missions"] : [id],
    );
    expect(knownToolOrder([...saved])).toEqual(["home", ...now, "appStore"]);
    // A personal one: the same, in its own order.
    const personal = PERSONAL_SIDEBAR_ITEMS.filter((id) => id !== "home" && id !== "appStore");
    expect(knownToolOrder(personal, true)).toEqual([...PERSONAL_SIDEBAR_ITEMS]);
    // Both are places like the others: Em Mais takes them out of sight, and back on their default is no choice.
    expect(inSidebarList(sidebarPlace({ home: "more" }, "home"), 0)).toBe(false);
    expect(inSidebarList(sidebarPlace({ appStore: "more" }, "appStore"), 0)).toBe(false);
    expect(withSidebarPlace({ home: "more" }, "home", "always")).toEqual({});
    expect(withSidebarPlace({}, "home", "always", true)).toEqual({ home: "always" });
  });
});
