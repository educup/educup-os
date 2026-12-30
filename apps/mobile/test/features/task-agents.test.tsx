import { describe, expect, test } from "bun:test";
import { type AgentTaskDelegation, ApiError, type TaskAgentInput, type TaskAgents } from "@agenteschat/client";
import {
  ADA_ID,
  ATLAS_ID,
  agentFor,
  controls,
  type FakeState,
  meWithRole,
  ORG_ID,
  phone,
  press,
  pressAction,
  pressable,
  seedState,
  show,
  swipeBack,
  words,
} from "../render";

const { TaskDelegationRow } = await import("../../src/features/agents/TaskDelegationRow");
const { ProjectTitles } = await import("../../src/features/issues/ProjectTitles");

/** An administrator's rights but for the ones left out. */
const without = (...missing: string[]) => {
  const state = seedState();
  meWithRole(
    state,
    ["post", "administrator", "manage_agents", "manage_connectors"].filter((p) => !missing.includes(p)),
  );
  return state;
};
const conflict = () => new ApiError(409, "conflict", "stale");

describe("an agent's switch", () => {
  const TITLE = "Manage tasks in connected projects";
  async function row(
    state: FakeState,
    {
      read = async () => ({ enabled: false, revision: "r0" }),
      write = async (input) => ({ enabled: input.enabled, revision: "r1" }),
    }: {
      read?: () => Promise<AgentTaskDelegation>;
      write?: (input: AgentTaskDelegation) => Promise<AgentTaskDelegation>;
    } = {},
  ) {
    const sent: AgentTaskDelegation[] = [];
    let reads = 0;
    await show(<TaskDelegationRow agent={await agentFor(state, ADA_ID)} />, {
      state,
      server: (api) => {
        api.agents.taskDelegation = async () => {
          reads++;
          return read();
        };
        api.agents.setTaskDelegation = async (_, __, input) => {
          sent.push(input);
          return write(input);
        };
      },
    });
    return { sent, reads: () => reads };
  }
  const isOn = () => document.querySelector("[role=switch]")?.getAttribute("aria-checked");

  test("is off until pressed, and a press sends the version it read", async () => {
    const { sent } = await row(seedState());
    expect(isOn()).toBe("false");
    await press(TITLE);
    expect(sent).toEqual([{ enabled: true, revision: "r0" }]);
    expect(isOn()).toBe("true");
  });

  test("isn't there, nor asked for, without the rights or on the right hand", async () => {
    const rightHand = seedState();
    Object.assign(rightHand.agents.find((a) => a.id === ADA_ID) ?? {}, { builtin: "right_hand" });
    for (const state of [without("administrator"), without("administrator", "manage_agents"), rightHand]) {
      const { reads } = await row(state);
      expect(words()).not.toContain(TITLE);
      expect(reads()).toBe(0);
    }
  });

  test("one that only answers its owner says so, and can't be turned on", async () => {
    const state = seedState();
    Object.assign(state.agents.find((a) => a.id === ADA_ID) ?? {}, {
      ownerUserId: state.me?.user.id,
      audience: { mode: "owner", userIds: [], roleIds: [], consultable: false },
    });
    const { sent } = await row(state);
    expect(words()).toContain("This agent only answers its owner.");
    expect(pressable(TITLE)).toBeNull();
    expect(sent).toEqual([]);
  });

  test("one that didn't load is never drawn as off, and is read again", async () => {
    let fails = true;
    await row(seedState(), {
      read: async () => {
        if (fails) throw new ApiError(500, "internal", "boom");
        return { enabled: true, revision: "r7" };
      },
    });
    expect(isOn()).toBeUndefined();
    fails = false;
    await pressAction(TITLE, "Try again");
    expect(isOn()).toBe("true");
  });

  test("over someone else's change it says so and shows what is saved now", async () => {
    await row(seedState(), { write: () => Promise.reject(conflict()) });
    await press(TITLE);
    expect(words()).toContain("Someone changed this first.");
    expect(isOn()).toBe("false");
  });
});

describe("a connected project's agent permissions", () => {
  const start = (): TaskAgents => ({
    agents: [
      { agentId: ADA_ID, name: "Ada", enabled: true, revision: "a0", repositoryIds: [], actions: [] },
      { agentId: ATLAS_ID, name: "Atlas", enabled: false, revision: "t0", repositoryIds: ["R-api"], actions: ["edit"] },
    ],
    repositories: [
      { id: "R-api", name: "sample/api", private: true },
      { id: "R-site", name: "sample/site", private: false },
    ],
  });
  async function project({
    state = seedState(),
    connected = true,
    sync = "active",
    read,
    write,
  }: {
    state?: FakeState;
    connected?: boolean;
    sync?: string;
    read?: () => Promise<TaskAgents>;
    write?: (input: TaskAgentInput) => Promise<TaskAgents>;
  } = {}) {
    let now = start();
    const sent: TaskAgentInput[] = [];
    let reads = 0;
    await show(<ProjectTitles projectId="project-1" />, {
      state,
      server: (api) => {
        api.issues.teamBoard = async (orgId) => ({
          status:
            connected && orgId === ORG_ID
              ? {
                  state: sync,
                  number: 4,
                  failures: 0,
                  lastSuccess: null,
                  syncing: false,
                  repositories: start().repositories,
                  defaultRepository: "R-api",
                  audience: { roleIds: [], userIds: [] },
                  tasks: 2,
                }
              : null,
        });
        api.issues.taskAgents = async () => {
          reads++;
          return read ? read() : now;
        };
        api.issues.setTaskAgent = async (_, __, input) => {
          sent.push(input);
          if (write) return write(input);
          now = {
            ...now,
            agents: now.agents.map((a) => (a.agentId === input.agentId ? { ...a, ...input, revision: "next" } : a)),
          };
          return now;
        };
      },
    });
    return { sent, reads: () => reads };
  }
  const HEADING = "Agent permissions";
  const checked = () =>
    [...document.querySelectorAll('[aria-checked="true"], [aria-selected="true"]')].map((el) =>
      el.getAttribute("aria-label"),
    );

  test("picking sends nothing: Save sends the one agent, its private repositories and its actions", async () => {
    const { sent, reads } = await project();
    expect(reads()).toBe(0);
    await press(HEADING);
    await press("Ada");
    expect(words()).not.toContain("sample/site");
    expect(controls().join()).not.toMatch(/delete/i);
    await press("sample/api");
    expect(words()).toContain("Choose at least one repository and one action.");
    expect(pressable("Save permissions")).toBeNull();
    await press("Create tasks");
    expect(sent).toEqual([]);
    await press("Save permissions");
    expect(sent).toEqual([{ agentId: ADA_ID, revision: "a0", repositoryIds: ["R-api"], actions: ["create"] }]);
    expect(words()).toContain("Permissions saved for Ada.");
    await press("Remove all permissions");
    expect(sent.at(-1)).toEqual({ agentId: ADA_ID, revision: "next", repositoryIds: [], actions: [] });
    expect(checked()).toEqual([]);
  });

  test("another agent waits until the choice is discarded, and leaving asks first", async () => {
    const { sent } = await project();
    await press(HEADING);
    await press("Ada");
    await press("sample/api");
    expect(pressable("Ada")).toBeNull();
    await swipeBack();
    expect(phone.back).toBe(0);
    await press("Keep editing");
    await press("Discard");
    await press("Ada");
    await press("Atlas");
    expect(checked()).toEqual(["sample/api", "Edit task details"]);
    expect(sent).toEqual([]);
  });

  test("an agent whose switch is off gets nothing new, leads to its access, and can lose what it has", async () => {
    const { sent } = await project();
    await press(HEADING);
    await press("Atlas");
    expect(pressable("sample/api")).toBeNull();
    expect(pressable("Save permissions")).toBeNull();
    await press("Remove all permissions");
    expect(sent).toEqual([{ agentId: ATLAS_ID, revision: "t0", repositoryIds: [], actions: [] }]);
    await press("Open agent");
    expect(phone.opened.at(-1)).toEqual({ pathname: "/agent-view/[id]", params: { id: ATLAS_ID, v: "access" } });
  });

  test("while the project's sync is paused nothing is given, only taken away", async () => {
    const held = start();
    Object.assign(held.agents[0] ?? {}, { repositoryIds: ["R-api"], actions: ["edit"] });
    const { sent } = await project({ sync: "paused", read: async () => held });
    await press(HEADING);
    await press("Ada");
    expect(words()).toContain("This project isn't syncing now.");
    expect([pressable("Create tasks"), pressable("Save permissions")]).toEqual([null, null]);
    await press("Remove all permissions");
    expect(sent).toEqual([{ agentId: ADA_ID, revision: "a0", repositoryIds: [], actions: [] }]);
  });

  test("a save over someone else's change drops the choice, any other failure keeps it", async () => {
    let refusal: Error = new ApiError(500, "internal", "boom");
    await project({ write: () => Promise.reject(refusal) });
    await press(HEADING);
    await press("Ada");
    await press("sample/api");
    await press("Create tasks");
    await press("Save permissions");
    expect(words()).not.toContain("boom");
    expect(checked()).toEqual(["sample/api", "Create tasks"]);
    refusal = conflict();
    await press("Save permissions");
    expect(words()).toContain("Someone changed these permissions first");
    expect(checked()).toEqual([]);
  });

  test("a list that didn't load says so and is read again", async () => {
    let fails = true;
    await project({
      read: async () => {
        if (fails) throw new ApiError(500, "internal", "boom");
        return start();
      },
    });
    await press(HEADING);
    expect(pressable("Ada")).toBeNull();
    fails = false;
    await press("Try again");
    expect(pressable("Ada")).not.toBeNull();
  });

  test("nobody without every right sees it, nor on a project that isn't shared as tasks", async () => {
    for (const options of [{ state: without("administrator") }, { connected: false }]) {
      const { reads } = await project(options);
      expect(words()).not.toContain(HEADING);
      expect(reads()).toBe(0);
    }
  });
});
