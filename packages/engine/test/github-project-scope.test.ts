import { expect, test } from "bun:test";
import { matchesScope, type ScopeIssue, scanProject, scopeCounter } from "../src/git/github-project-scope";

const now = Date.parse("2026-04-07T12:00Z");
const sample: ScopeIssue = {
  id: "A",
  state: "OPEN",
  createdAt: "2026-04-01T00:00Z",
  status: "Ready",
  labels: ["bug"],
  sprints: [],
};
const sprint = (d: string) => ({ ...sample, id: d, sprints: [{ title: d, startDate: d, duration: 7 }] });
test("backlog, closed history, UTC sprint boundaries, since and combined custom criteria", () => {
  const old = sprint("2026-03-31"),
    current = sprint("2026-04-07"),
    future = sprint("2026-04-14"),
    closed = { ...sample, id: "B", state: "CLOSED" };
  const list = [sample, old, current, future, closed];
  for (const [kind, expected] of [
    ["active", [sample, old, current, future]],
    ["current", [current]],
    ["future", [current, future]],
    ["all", list],
  ] as const)
    expect(list.filter((i) => matchesScope(i, { kind }, now))).toEqual([...expected]);
  expect(matchesScope(sample, { kind: "since", since: "2026-04-01" }, now)).toBe(true);
  expect(matchesScope(sample, { kind: "since", since: "2026-04-02" }, now)).toBe(false);
  const filter = { kind: "custom", states: ["Ready"], sprints: [current.id], labels: ["Bug"] } as const;
  expect(
    list.filter((i) =>
      matchesScope(
        i,
        { ...filter, states: [...filter.states], sprints: [...filter.sprints], labels: [...filter.labels] },
        now,
      ),
    ),
  ).toEqual([current]);
  const counts = scopeCounter({ kind: "current" }, now);
  for (const item of [...list, old, current]) counts.add(item);
  expect(counts.result()).toEqual({ total: 5, included: 1, excluded: 4, past: 1 });
});
test("an incomplete scan fails instead of returning a partial total", async () => {
  await expect(
    scanProject(
      async () => ({ items: [], next: "same" }),
      () => {},
    ),
  ).rejects.toThrow("project.cursor");
});
