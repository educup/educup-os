import { expect, test } from "bun:test";
import { visibleAppLinks } from "../src/lib/apps";

test("search matches name and category and drops the previous workspace", () => {
  const item = {
    ownerId: "o",
    id: "a",
    name: "Balances",
    category: "Leave",
    url: "https://example.com",
    audience: "workspace" as const,
  };
  const catalog = { orgId: "one", manage: false, items: [item] };
  for (const term of ["", " BAL ", "leave"]) expect(visibleAppLinks(catalog, "one", term)).toEqual([item]);
  expect(visibleAppLinks(catalog, "two", "")).toEqual([]);
  expect(visibleAppLinks(catalog, "one", "time")).toEqual([]);
});
