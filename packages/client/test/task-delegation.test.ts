import { expect, test } from "bun:test";
import {
  sameTaskAccess,
  setsTaskAgents,
  setsTaskDelegation,
  type TaskAgent,
  taskAgentDraft,
  toggleTaskAction,
  toggleTaskRepository,
  wholeTaskAccess,
} from "../src/lib/task-delegation";

const org = (...permissions: string[]) => ({ permissions }) as Parameters<typeof setsTaskAgents>[0];
const admin = org("administrator", "manage_agents", "manage_connectors");

test("the switch is for administrators who manage agents, on a shared agent still in the team", () => {
  expect(setsTaskDelegation(admin, { scope: "workspace", canManage: true })).toBe(true);
  // An older server says neither.
  expect(setsTaskDelegation(admin, {})).toBe(true);
  expect(setsTaskDelegation(org("manage_agents"), {})).toBe(false);
  expect(setsTaskDelegation(org("administrator"), {})).toBe(false);
  for (const agent of [
    { scope: "personal" as const },
    { builtin: "right_hand" as const },
    { former: "archived" as const },
    { canManage: false },
    undefined,
  ])
    expect(setsTaskDelegation(admin, agent)).toBe(false);
});

test("a project's agent permissions ask for managing connections too", () => {
  expect(setsTaskAgents(admin)).toBe(true);
  expect(setsTaskAgents(org("administrator", "manage_agents"))).toBe(false);
  expect(setsTaskAgents(org("manage_agents", "manage_connectors"))).toBe(false);
});

test("a choice starts from what is saved, without repositories the project no longer shares", () => {
  const saved: TaskAgent = {
    agentId: "nina",
    name: "Nina",
    enabled: true,
    revision: "r1",
    repositoryIds: ["gone", "api"],
    actions: ["close", "create"],
  };
  const draft = taskAgentDraft(saved, [{ id: "api" }, { id: "app" }]);
  expect(draft).toEqual({ agentId: "nina", revision: "r1", repositoryIds: ["api"], actions: ["create", "close"] });
  // On and off again is no change, whatever the order.
  const back = toggleTaskAction(toggleTaskAction(draft, "create"), "create");
  expect(sameTaskAccess(back, draft)).toBe(true);
  expect(wholeTaskAccess(draft)).toBe(true);
  const noRepository = toggleTaskRepository(draft, "api");
  expect(wholeTaskAccess(noRepository)).toBe(false);
  expect(wholeTaskAccess({ ...noRepository, actions: [] })).toBe(true);
});
