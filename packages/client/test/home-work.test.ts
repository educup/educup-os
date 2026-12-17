import { expect, test } from "bun:test";
import type { WorkingRun } from "../src/api/types";
import { priorities } from "../src/lib/home";
import { delegatedWork } from "../src/lib/working";

test("hand-offs grouped by source, excluding background work and waiting requests", () => {
  const run: WorkingRun = {
    agentId: "a",
    runId: "r",
    forAgentId: "lead",
    threadId: "root",
    channelId: "c",
    channelKind: "channel",
    channelName: "Team",
    startedAt: null,
    createdAt: "2026-01-01",
    label: null,
    status: "running",
  };
  const rows = delegatedWork([
    run,
    { ...run, agentId: "b" },
    { ...run, agentId: "c", status: "waiting_input" },
    { ...run, agentId: "d", background: true },
    { ...run, threadId: "other" },
    { ...run, threadId: null, forAgentId: null },
  ]);
  expect(rows.map((group) => group.map((w) => w.agentId))).toEqual([["a", "b"], ["a"]]);
});
test("priorities preserve the original list and omit done tasks", () => {
  const issue = { status: "todo", priority: "normal", dueDate: null } as const;
  const input = [
    issue,
    { ...issue, status: "done" as const },
    { ...issue, dueDate: "2026-01-01" },
    { ...issue, priority: "high" as const },
  ];
  expect(priorities(input).map((i) => input.indexOf(i))).toEqual([3, 2, 0]);
  expect(input[0]).toBe(issue);
});
