import { expect, test } from "bun:test";
import { placementChange, refreshIds } from "../src/features/dashboards/placements";

test("detaching a reference preserves the original dashboard, routine and history", () => {
  const w = { id: "sample", dashboardId: "original" };
  const b = { id: "another", kind: "home", canEdit: true };
  expect(placementChange(b, w, "remove")).toEqual({
    dashboardId: b.id,
    home: true,
    widgets: [],
    placement: { action: "remove", widgetId: w.id },
  });
  expect(placementChange({ ...b, id: w.dashboardId }, w, "remove")).toBeNull();
  expect(placementChange({ ...b, canEdit: false }, w, "add")).toBeNull();
});
test("only an editor refreshes idle originals, once each", () => {
  const w = { id: "sample", dashboardId: "original", status: "ok" } as const;
  const b = {
    id: "original",
    canEdit: true,
    widgets: [w, w, { ...w, id: "ref", dashboardId: "another" }, { ...w, id: "busy", status: "updating" as const }],
  };
  expect(refreshIds(b)).toEqual(["sample"]);
  expect(refreshIds({ ...b, canEdit: false })).toEqual([]);
});
