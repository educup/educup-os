import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AgentTaskDelegation, ApiError, type TaskAgentInput, type TaskAgents } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const key = async (el: HTMLElement, k: string) => {
  el.focus();
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(3);
};
/** A save that answers when the test says so. */
function held<T>() {
  let settleIt: { resolve: (v: T) => void; reject: (e: unknown) => void } | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    settleIt = { resolve, reject };
  });
  const end = async (go: () => void) => {
    await act(async () => go());
    await settle(5);
  };
  return {
    promise,
    resolve: (v: T) => end(() => settleIt?.resolve(v)),
    reject: (e: unknown) => end(() => settleIt?.reject(e)),
  };
}
const conflict = () => new ApiError(409, "conflict", "stale");

describe("an agent's switch", () => {
  const TITLE = "Gerenciar tarefas em projetos conectados";
  const toggle = () => screen().queryByRole("switch", { name: TITLE }) as HTMLButtonElement | null;
  const isOn = () => toggle()?.getAttribute("aria-checked");

  async function open({
    state = seedState(),
    read = async () => ({ enabled: false, revision: "r0" }),
    write = async (input) => ({ enabled: input.enabled, revision: "r1" }),
    agentId = ADA_ID,
  }: {
    state?: ReturnType<typeof seedState>;
    read?: (agentId: string) => Promise<AgentTaskDelegation>;
    write?: (input: AgentTaskDelegation, agentId: string) => Promise<AgentTaskDelegation>;
    agentId?: string;
  } = {}) {
    const api = createFakeApi(state);
    const sent: [string, AgentTaskDelegation][] = [];
    const reads: string[] = [];
    api.agents.taskDelegation = async (_, id) => {
      reads.push(id);
      return read(id);
    };
    api.agents.setTaskDelegation = async (_, id, input) => {
      sent.push([id, input]);
      return write(input, id);
    };
    await renderApp(`/org/${ORG_ID}/agents/${agentId}?tab=access`, { api });
    await settle(10);
    return { sent, reads };
  }

  test("is off until pressed, and a press sends the version it read", async () => {
    const { sent } = await open();
    expect(isOn()).toBe("false");
    expect(sent).toEqual([]);
    await click(toggle() as Element);
    expect(sent).toEqual([[ADA_ID, { enabled: true, revision: "r0" }]]);
    expect(isOn()).toBe("true");
    // Off again goes over the version the save gave.
    await click(toggle() as Element);
    expect(sent.at(-1)).toEqual([ADA_ID, { enabled: false, revision: "r1" }]);
  });

  test("isn't there, nor asked for, without the rights or on an agent it isn't for", async () => {
    const member = seedState();
    meWithRole(member, ["manage_agents", "manage_connectors"]);
    const rightHand = seedState();
    Object.assign(rightHand.agents.find((a) => a.id === ADA_ID) ?? {}, { builtin: "right_hand" });
    for (const state of [member, rightHand]) {
      const { reads } = await open({ state });
      expect(toggle()).toBeNull();
      expect(reads).toEqual([]);
      cleanup();
    }
  });

  test("an agent that only answers its owner says so, and can't be turned on", async () => {
    const state = seedState();
    Object.assign(state.agents.find((a) => a.id === ADA_ID) ?? {}, {
      ownerUserId: state.me?.user.id,
      audience: { mode: "owner", userIds: [], roleIds: [], consultable: false },
    });
    await open({ state });
    expect(toggle()?.disabled).toBe(true);
    expect(screen().getByText(/^Este agente só responde a quem é dono dele/)).toBeTruthy();
  });

  test("a refusal by the server hides it", async () => {
    await open({ read: () => Promise.reject(new ApiError(403, "forbidden", "no")) });
    expect(screen().queryByText(TITLE)).toBeNull();
  });

  test("while it loads or after it fails it is never drawn as off, and it can be read again", async () => {
    let fails = true;
    await open({
      read: async () => {
        if (fails) throw new ApiError(500, "internal", "boom");
        return { enabled: true, revision: "r7" };
      },
    });
    expect(screen().getByText(TITLE)).toBeTruthy();
    expect(toggle()).toBeNull();
    fails = false;
    const row = screen().getByText(TITLE).closest(".ac-setrow") as HTMLElement;
    await click(within(row).getByRole("button", { name: "Tentar de novo" }));
    expect(isOn()).toBe("true");
  });

  test("over someone else's change it says so and shows what is saved now", async () => {
    let saved = { enabled: false, revision: "r0" };
    const { sent } = await open({
      read: async () => saved,
      write: async () => {
        saved = { enabled: false, revision: "r9" };
        throw conflict();
      },
    });
    await click(toggle() as Element);
    expect(screen().getByText("Alguém mudou isto antes. Confira e tente de novo.")).toBeTruthy();
    expect(isOn()).toBe("false");
    await click(toggle() as Element);
    expect(sent.at(-1)?.[1].revision).toBe("r9");
  });

  test("one press while it saves is one save", async () => {
    const save = held<AgentTaskDelegation>();
    const { sent } = await open({ write: () => save.promise });
    await click(toggle() as Element);
    expect(toggle()?.disabled).toBe(true);
    await click(toggle() as Element);
    expect(sent).toHaveLength(1);
    await save.resolve({ enabled: true, revision: "r1" });
    expect(toggle()?.disabled).toBe(false);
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
      { id: "R-app", name: "sample/app", private: true },
      { id: "R-site", name: "sample/site", private: false },
    ],
  });
  const HEADING = "Permissões de agentes";

  async function open({
    state = seedState(),
    connected = true,
    sync = "active",
    read,
    write,
    edit = false,
  }: {
    state?: ReturnType<typeof seedState>;
    connected?: boolean;
    sync?: string;
    read?: () => Promise<TaskAgents>;
    write?: (input: TaskAgentInput) => Promise<TaskAgents>;
    edit?: boolean;
  } = {}) {
    const api = createFakeApi(state);
    const project = await api.issues.createProject(ORG_ID, { name: "Clínica Teo", color: "teal" });
    const now = { value: start() };
    const sent: TaskAgentInput[] = [];
    let reads = 0;
    api.issues.teamBoard = async () => ({
      status: connected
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
      return read ? read() : now.value;
    };
    api.issues.setTaskAgent = async (_, __, input) => {
      sent.push(input);
      if (write) return write(input);
      now.value = {
        ...now.value,
        agents: now.value.agents.map((a) =>
          a.agentId === input.agentId ? { ...a, ...input, revision: `${a.revision}+` } : a,
        ),
      };
      return now.value;
    };
    await renderApp(`/org/${ORG_ID}/issues?project=${project.id}`, { api });
    await settle(8);
    if (edit) {
      await key(screen().getByRole("button", { name: "Mais opções" }), "Enter");
      await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar projeto" }));
      await click(screen().getByText("Conectar ao GitHub Projects"));
    } else {
      const mark = document.querySelector(".project-github button");
      if (mark) {
        await click(mark);
        const settings = screen().queryByRole("button", { name: "Configurar sincronização com GitHub" });
        if (settings) await click(settings);
      }
    }
    await settle(6);
    return { sent, now, reads: () => reads };
  }
  const dialog = () => within(screen().getByRole("dialog"));
  const unfold = async () => click(dialog().getByText(HEADING));
  const agentField = () => dialog().getByRole("combobox", { name: /^Agente/ }) as HTMLButtonElement;
  const choose = async (name: string) => {
    await click(agentField());
    await click(screen().getByRole("option", { name: new RegExp(`^${name}`) }));
  };
  const box = (name: string) => dialog().getByRole("checkbox", { name }) as HTMLButtonElement;
  const ticked = () =>
    dialog()
      .getAllByRole("checkbox")
      .filter((c) => c.getAttribute("aria-checked") === "true" || (c as HTMLInputElement).checked)
      .map((c) => c.closest("label")?.textContent);
  const button = (name: string) => dialog().queryByRole("button", { name }) as HTMLButtonElement | null;
  const SAVE = "Salvar permissões";
  const REVOKE = "Remover todas as permissões";

  test("picking sends nothing: Save sends the one agent, its private repositories and its actions", async () => {
    const { sent, reads } = await open();
    expect(reads()).toBe(0);
    await unfold();
    expect(reads()).toBe(1);
    expect(dialog().queryAllByRole("checkbox")).toEqual([]);
    await choose("Ada");
    expect(ticked()).toEqual([]);
    expect(dialog().queryByText("sample/site")).toBeNull();
    // Deleting is never offered.
    expect(
      dialog()
        .getAllByRole("checkbox")
        .some((c) => /exclu|apag/i.test(c.closest("label")?.textContent ?? "")),
    ).toBe(false);
    expect(button(SAVE)?.disabled).toBe(true);
    await click(box("sample/api"));
    expect(dialog().getByText("Escolha pelo menos um repositório e uma ação.")).toBeTruthy();
    expect(button(SAVE)?.disabled).toBe(true);
    await click(box("Criar tarefas"));
    await click(box("Fechar tarefas"));
    expect(sent).toEqual([]);
    await click(button(SAVE) as Element);
    expect(sent).toEqual([{ agentId: ADA_ID, revision: "a0", repositoryIds: ["R-api"], actions: ["create", "close"] }]);
    expect(dialog().getByText("Permissões de Ada salvas.")).toBeTruthy();
    expect(ticked()).toEqual(["sample/api", "Criar tarefas", "Fechar tarefas"]);
    // Taking them back goes over the new version, with both lists empty.
    await click(button(REVOKE) as Element);
    expect(sent.at(-1)).toEqual({ agentId: ADA_ID, revision: "a0+", repositoryIds: [], actions: [] });
    expect(ticked()).toEqual([]);
    expect(button(REVOKE)).toBeNull();
  });

  test("another agent waits until the choice is saved or discarded, and never gets it", async () => {
    const { sent } = await open();
    await unfold();
    await choose("Ada");
    await click(box("sample/app"));
    expect(agentField().disabled).toBe(true);
    await click(button("Descartar") as Element);
    expect(ticked()).toEqual([]);
    await choose("Atlas");
    expect(ticked()).toEqual(["sample/api", "Editar os detalhes das tarefas"]);
    expect(sent).toEqual([]);
  });

  test("an agent whose switch is off gets nothing new, says where to turn it on, and can lose what it has", async () => {
    const { sent } = await open();
    await unfold();
    await choose("Atlas");
    expect(box("sample/app").disabled).toBe(true);
    expect(button(SAVE)).toBeNull();
    expect(dialog().getByRole("link", { name: "Abrir agente" }).getAttribute("href")).toContain(
      `/agents/${ATLAS_ID}?tab=access`,
    );
    await click(button(REVOKE) as Element);
    expect(sent).toEqual([{ agentId: ATLAS_ID, revision: "t0", repositoryIds: [], actions: [] }]);
  });

  test("while the project's sync is paused nothing is given, only taken away", async () => {
    const paused = start();
    Object.assign(paused.agents[0] ?? {}, { repositoryIds: ["R-api"], actions: ["edit"] });
    const { sent } = await open({ sync: "paused", read: async () => paused });
    await unfold();
    await choose("Ada");
    expect(dialog().getByText(/^Este projeto não está sincronizando agora/)).toBeTruthy();
    expect(box("sample/app").disabled).toBe(true);
    expect(button(SAVE)).toBeNull();
    await click(button(REVOKE) as Element);
    expect(sent).toEqual([{ agentId: ADA_ID, revision: "a0", repositoryIds: [], actions: [] }]);
  });

  test("over someone else's change nothing is kept: it says so and starts from what is saved now", async () => {
    const latest = start();
    let changed = false;
    const { sent } = await open({
      read: async () => (changed ? latest : start()),
      write: async () => {
        Object.assign(latest.agents[0] ?? {}, { revision: "a9", repositoryIds: ["R-app"], actions: ["sprint"] });
        changed = true;
        throw conflict();
      },
    });
    await unfold();
    await choose("Ada");
    await click(box("sample/api"));
    await click(box("Criar tarefas"));
    await click(button(SAVE) as Element);
    expect(dialog().getByRole("alert").textContent).toContain("Alguém mudou estas permissões antes");
    expect(ticked()).toEqual(["sample/app", "Mudar o sprint"]);
    await click(box("Fechar tarefas"));
    await click(button(SAVE) as Element);
    expect(sent.at(-1)?.revision).toBe("a9");
  });

  test("a save that fails keeps the choice, and says so", async () => {
    await open({ write: () => Promise.reject(new TypeError("Failed to fetch")) });
    await unfold();
    await choose("Ada");
    await click(box("sample/api"));
    await click(box("Criar tarefas"));
    await click(button(SAVE) as Element);
    expect(dialog().getByRole("alert").textContent).not.toContain("Failed");
    expect(ticked()).toEqual(["sample/api", "Criar tarefas"]);
    expect(button(SAVE)?.disabled).toBe(false);
  });

  test("while it saves nothing changes and it isn't sent twice", async () => {
    const save = held<TaskAgents>();
    const { sent } = await open({ write: () => save.promise });
    await unfold();
    await choose("Ada");
    await click(box("sample/api"));
    await click(box("Criar tarefas"));
    await click(button(SAVE) as Element);
    expect(box("Fechar tarefas").disabled).toBe(true);
    expect(agentField().disabled).toBe(true);
    await click(button(SAVE) as Element);
    expect(sent).toHaveLength(1);
    await save.reject(new ApiError(500, "internal", "boom"));
    expect(box("Fechar tarefas").disabled).toBe(false);
  });

  test("a list that didn't load says so and is read again", async () => {
    let fails = true;
    await open({
      read: async () => {
        if (fails) throw new ApiError(500, "internal", "boom");
        return start();
      },
    });
    await unfold();
    expect(dialog().queryByRole("combobox", { name: /^Agente/ })).toBeNull();
    fails = false;
    await click(button("Tentar de novo") as Element);
    expect(agentField()).toBeTruthy();
  });

  test("the project's own Save doesn't close over permissions chosen and not saved", async () => {
    await open({ edit: true });
    await unfold();
    await choose("Ada");
    expect(button("Salvar")?.disabled).toBe(false);
    await click(box("sample/api"));
    expect(button("Salvar")?.disabled).toBe(true);
    // Folded over them, they stay, and what holds Save is still said.
    const fold = async (name: string, open: boolean) => {
      const details = dialog().getByText(name).closest("details") as HTMLDetailsElement;
      await act(async () => {
        details.open = open;
        fireEvent(details, new Event("toggle"));
      });
      await settle(4);
    };
    await fold("Conectar ao GitHub Projects", false);
    const said = dialog().getAllByText(/^Mudanças ainda não salvas/);
    expect(said.some((p) => !p.closest("details"))).toBe(true);
    await fold("Conectar ao GitHub Projects", true);
    expect(ticked()).toEqual(["sample/api"]);
    await click(box("Criar tarefas"));
    await click(button("Descartar") as Element);
    expect(button("Salvar")?.disabled).toBe(false);
  });

  test("nobody without every right sees it, nor on a project that isn't shared as tasks", async () => {
    const state = seedState();
    meWithRole(state, ["post", "manage_connectors", "manage_agents"]);
    const member = await open({ state });
    expect(dialog().getByText(/Compartilhado do GitHub/)).toBeTruthy();
    expect(screen().queryByText(HEADING)).toBeNull();
    expect(member.reads()).toBe(0);
    cleanup();
    const apart = await open({ connected: false });
    expect(screen().queryByText(HEADING)).toBeNull();
    expect(apart.reads()).toBe(0);
  });
});
