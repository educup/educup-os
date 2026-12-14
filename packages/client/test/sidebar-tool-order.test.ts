import { describe, expect, test } from "bun:test";
import type { SidebarItem } from "../src/api/types";
import {
  knownToolOrder,
  moveSection,
  moveShownTool,
  offeredTools,
  offersCode,
  placeTool,
  SIDEBAR_ITEMS,
  withMissingTools,
} from "../src/lib/sidebar-items";

const order: SidebarItem[] = [...SIDEBAR_ITEMS];

describe("the tools' order", () => {
  test("a tool dropped before or after another takes that place; on itself or an unknown one, nothing moves", () => {
    expect(placeTool(order, "drive", "threads", "before").slice(0, 4)).toEqual([
      "waiting",
      "agents",
      "drive",
      "threads",
    ]);
    expect(placeTool(order, "drive", "issues", "after").slice(2, 5)).toEqual(["threads", "issues", "drive"]);
    expect(placeTool(order, "drive", "drive", "after")).toEqual(order);
    expect(placeTool(order, "drive", "nope" as SidebarItem, "after")).toEqual(order);
    expect(new Set(placeTool(order, "calendar", "threads", "before")).size).toBe(order.length);
  });

  test("up and down step past the next tool shown in the list, over the ones in More between them", () => {
    const shown: SidebarItem[] = ["threads", "issues", "drive"];
    // Wiki sits in More between Issues and Drive: Drive up lands before Issues, in one step.
    const up = moveShownTool(order, shown, "drive", -1);
    expect(up.filter((x) => shown.includes(x))).toEqual(["threads", "drive", "issues"]);
    const down = moveShownTool(order, shown, "threads", 1);
    expect(down.filter((x) => shown.includes(x))).toEqual(["issues", "threads", "drive"]);
    expect(moveShownTool(order, shown, "threads", -1)).toEqual(order);
    expect(moveShownTool(order, shown, "drive", 1)).toEqual(order);
  });

  test("a tool this build has no page for (newer, or removed) is dropped, one the saved order lacks takes its place", () => {
    // The inbox took over approvals and agent improvements.
    const saved = ["drive", "from_a_newer_server", "approvals", "proposals", "threads"] as SidebarItem[];
    const known = knownToolOrder(saved);
    expect(known.filter((id) => id === "drive" || id === "threads")).toEqual(["drive", "threads"]);
    expect(known.slice(0, 2)).toEqual(["waiting", "agents"]);
    expect([...known].sort()).toEqual([...SIDEBAR_ITEMS].sort());
    expect(knownToolOrder([])).toEqual(order);
  });

  test("a tool missing from a saved order goes right after the one it follows by default, else first", () => {
    expect(withMissingTools(["c", "a"], ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    expect(withMissingTools(["c", "b"], ["a", "b", "c"])).toEqual(["a", "c", "b"]);
    expect(withMissingTools(["b", "b"], ["a", "b", "c"])).toEqual(["a", "b", "c"]);
    // A complete order saved before Agentes: only Agentes moves in, after the inbox wherever the inbox is.
    const old = order.filter((id) => id !== "agents");
    const moved = [old[2], ...old.filter((_, i) => i !== 2)] as SidebarItem[];
    const known = knownToolOrder(moved);
    expect(known.filter((id) => id !== "agents") as SidebarItem[]).toEqual(moved);
    expect(known.indexOf("agents")).toBe(known.indexOf("waiting") + 1);
  });

  test("the setup dialog moves a tool one place in the whole order", () => {
    expect(moveSection(order, "issues", -1).slice(0, 4)).toEqual(["waiting", "agents", "issues", "threads"]);
    expect(moveSection(order, "taskManager", 1)).toEqual(order);
  });
});

describe("Code, only where it has anything (ADR 0215 §12)", () => {
  test("offered with an agent that programs or a session of mine, or where I put it in the list myself", () => {
    expect(offersCode(true)).toBe(true);
    expect(offersCode(false)).toBe(false);
    // A server without Code says nothing: not offered.
    expect(offersCode(undefined)).toBe(false);
    expect(offersCode(false, { code: "always" })).toBe(true);
    expect(offersCode(false, { code: "more" })).toBe(false);
  });

  test("the tools without it where it isn't offered, the rest in their order", () => {
    expect(offeredTools(order, false)).toEqual(order.filter((id) => id !== "code"));
    expect(offeredTools(order, true)).toEqual(order);
    expect(offeredTools(order, undefined, { code: "always" })).toEqual(order);
  });
});
