import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { domWindow, setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Issue, IssuesView, ProjectField } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { localDay } from "@agenteschat/client/lib/sprints";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const wide = (width: number) => domWindow().happyDOM.setViewport({ width });
afterEach(() => {
  cleanup();
  wide(1024);
});

const click = async (el: Element, over: object = {}) => {
  await act(async () => fireEvent.click(el, over));
  await settle(4);
};
const press = async (el: HTMLElement, key: string, over: object = {}) => {
  await act(async () => {
    el.focus();
    fireEvent.keyDown(el, { key, ...over });
    fireEvent.keyUp(el, { key, ...over });
  });
  await settle(4);
};
const cardOf = (n: number) => document.querySelector<HTMLElement>(`[data-card="${n}"]`) as HTMLElement;
const boxOf = (n: number) => screen().getByRole("checkbox", { name: `Selecionar #${n}` });
const rows = () =>
  [...document.querySelectorAll<HTMLElement>(".issues-body [data-card]")].map((c) => Number(c.dataset.card));
const picked = () =>
  [...document.querySelectorAll('.issues-body [data-slot] .issue-pick[data-state="checked"]')].map((b) =>
    Number(b.getAttribute("aria-label")?.replace(/\D/g, "")),
  );
const bar = () => screen().queryByRole("toolbar", { name: "Itens selecionados" });
const act_ = (name: string) => within(bar() as HTMLElement).getByRole("button", { name });
const toastButton = () => screen().getByRole("button", { name: "Desfazer" });

async function go({
  view = {},
  search = "",
  prepare,
  change,
}: {
  view?: Partial<IssuesView>;
  search?: string;
  prepare?: (api: ReturnType<typeof createFakeApi>, state: ReturnType<typeof seedState>) => Promise<unknown>;
  change?: (api: ReturnType<typeof createFakeApi>) => void;
} = {}) {
  wide(1400);
  const state = seedState({ issuesView: { ...structuredClone(ISSUES_VIEW_DEFAULT), layout: "list", ...view } });
  const api = createFakeApi(state);
  await prepare?.(api, state);
  change?.(api);
  const update = spyOn(api.issues, "update");
  const list = spyOn(api.issues, "list");
  await renderApp(`/org/${ORG_ID}/issues${search}`, { api });
  await settle(8);
  const byNumber = async (n: number) => (await api.issues.list(ORG_ID)).find((i) => i.number === n) as Issue;
  return { state, api, update, list, byNumber };
}

describe("picking tasks", () => {
  test("a box picks its row, Shift the ones between, and a plain press still opens the task", async () => {
    await go();
    const [a, b, c, d] = rows() as [number, number, number, number];
    expect(bar()).toBeNull();
    await click(boxOf(a));
    expect(picked()).toEqual([a]);
    expect(bar()?.textContent).toContain("1 selecionada");
    await click(boxOf(d), { shiftKey: true });
    expect(picked()).toEqual([a, b, c, d]);
    await click(boxOf(b));
    expect(picked()).toEqual([a, c, d]);
    await click(cardOf(b));
    expect(screen().getByRole("dialog")).toBeTruthy();
    expect(picked()).toEqual([a, c, d]);
  });

  test("Ctrl or ⌘ and a press, x, Ctrl+A in the list and Esc", async () => {
    await go();
    const [a, b] = rows() as [number, number];
    await click(cardOf(a), { ctrlKey: true });
    await click(cardOf(b), { metaKey: true });
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(picked()).toEqual([a, b]);
    await press(cardOf(a), "x");
    expect(picked()).toEqual([b]);
    // Away from the list, Ctrl+A is the browser's.
    await press(screen().getByRole("button", { name: /^Nova tarefa/ }), "a", { ctrlKey: true });
    expect(picked()).toEqual([b]);
    await press(cardOf(a), "a", { ctrlKey: true });
    expect(picked()).toEqual(rows());
    await press(cardOf(a), "Escape");
    expect(picked()).toEqual([]);
    expect(bar()).toBeNull();
  });

  test("a group's heading picks its group and takes it off; a folded one is not in Select all", async () => {
    const { state } = await go();
    const group = screen().getByRole("region", { name: "A fazer" });
    const its = [...group.querySelectorAll<HTMLElement>("[data-card]")].map((x) => Number(x.dataset.card));
    const box = () =>
      within(screen().getByRole("region", { name: "A fazer" })).getByRole("checkbox", { name: "Selecionar A fazer" });
    await click(box());
    expect(picked()).toEqual(its);
    await click(boxOf(its[0] as number));
    expect(box().getAttribute("aria-checked")).toBe("mixed");
    await click(box());
    expect(picked()).toEqual(its);
    await click(box());
    expect(bar()).toBeNull();
    await click(within(group).getByRole("button", { name: "Recolher A fazer" }));
    expect(state.issuesView?.collapsed).toHaveLength(1);
    const [first] = rows() as [number];
    await press(cardOf(first), "a", { ctrlKey: true });
    expect(bar()?.textContent).toContain(`${rows().length} selecionadas`);
    expect(box().getAttribute("aria-checked")).toBe("false");
  });

  test("on the board, Ctrl and a press or x picks a card, which shows its check", async () => {
    await go({ view: { layout: "board" } });
    const [a, b] = rows() as [number, number];
    await click(cardOf(a), { ctrlKey: true });
    await press(cardOf(b), "x");
    expect(picked()).toEqual([a, b]);
    expect(cardOf(a).closest("[data-slot]")?.querySelector(".issue-pickring")).toBeTruthy();
    await click(boxOf(a));
    expect(picked()).toEqual([b]);
  });

  test("a task the view no longer shows is no longer picked, and another layout starts with none", async () => {
    await go();
    const [a] = rows() as [number];
    await press(cardOf(a), "a", { ctrlKey: true });
    const search = screen().getByRole("searchbox", { name: "Buscar tarefas" });
    const title = (cardOf(a).querySelector(".issue-list__title") as HTMLElement).title;
    await act(async () => fireEvent.change(search, { target: { value: title } }));
    await settle(8);
    const left = rows();
    expect(picked()).toEqual(left);
    await act(async () => fireEvent.change(search, { target: { value: "" } }));
    await settle(8);
    expect(rows().length).toBeGreaterThan(left.length);
    expect(picked()).toEqual(left);
    await click(screen().getByRole("button", { name: /^Exibição: / }));
    await click(screen().getByRole("button", { name: "Quadro" }));
    await settle(5);
    expect(bar()).toBeNull();
  });

  test("who only reads tasks gets no box, no key and no bar", async () => {
    await go({
      prepare: async (_api, state) => {
        const org = state.me?.organizations[0];
        if (org) org.permissions = ["read"];
      },
    });
    const [a] = rows() as [number];
    expect(screen().queryAllByRole("checkbox")).toHaveLength(0);
    await press(cardOf(a), "x");
    expect(bar()).toBeNull();
  });
});

describe("changing them", () => {
  const pickTwo = async () => {
    const [a, b] = rows() as [number, number];
    await click(boxOf(a));
    await click(boxOf(b));
    return [a, b] as const;
  };

  test("a priority for all, the lists read once, and Undo gives each its own back", async () => {
    const { update, list, byNumber } = await go();
    const [a, b] = await pickTwo();
    const was = [(await byNumber(a)).priority, (await byNumber(b)).priority];
    update.mockClear();
    list.mockClear();
    await click(act_("Prioridade"));
    await click(screen().getByRole("menuitemcheckbox", { name: "Alta" }));
    await settle(6);
    expect(list.mock.calls.length).toBe(1);
    expect([(await byNumber(a)).priority, (await byNumber(b)).priority]).toEqual(["high", "high"]);
    const changed = was.filter((p) => p !== "high").length;
    expect(update).toHaveBeenCalledTimes(changed);
    expect(screen().getByText(changed === 1 ? "1 tarefa alterada" : `${changed} tarefas alteradas`)).toBeTruthy();
    // Still picked, for the next change.
    expect(picked()).toEqual(expect.arrayContaining([a, b]));
    await click(toastButton());
    await settle(6);
    expect([(await byNumber(a)).priority, (await byNumber(b)).priority]).toEqual(was);
  });

  test("the stage moves them together", async () => {
    const { byNumber } = await go();
    const [a, b] = await pickTwo();
    await click(act_("Etapa"));
    await click(screen().getByRole("menuitemcheckbox", { name: "Feito" }));
    await settle(6);
    expect([(await byNumber(a)).status, (await byNumber(b)).status]).toEqual(["done", "done"]);
  });

  test("someone on some of them shows a dash; put on all, everyone else stays", async () => {
    const other = { type: "agent", id: ATLAS_ID } as const;
    const { update, byNumber } = await go({
      prepare: async (api) => {
        const [first, ...others] = (await api.issues.list(ORG_ID)).filter((i) => i.status === "todo");
        await api.issues.update(ORG_ID, first?.id as string, { assignees: [{ type: "agent", id: ADA_ID }] });
        for (const i of others) await api.issues.update(ORG_ID, i.id, { assignees: [other] });
      },
    });
    await click(screen().getByRole("checkbox", { name: "Selecionar A fazer" }));
    const its = picked();
    expect(its.length).toBeGreaterThan(1);
    update.mockClear();
    await click(act_("Responsável"));
    const box = () =>
      within(screen().getByRole("dialog", { name: "Responsável" })).getByRole("checkbox", { name: /^Ada/ });
    expect(box().getAttribute("aria-checked")).toBe("mixed");
    await click(box());
    expect(box().getAttribute("aria-checked")).toBe("true");
    // Nothing goes until it closes.
    expect(update).not.toHaveBeenCalled();
    await click(screen().getByRole("button", { name: "Pronto" }));
    await settle(6);
    const now = await Promise.all(its.map(byNumber));
    for (const i of now) expect(i.assignees.some((x) => x.id === ADA_ID)).toBe(true);
    expect(now.filter((i) => i.assignees.some((x) => x.id === other.id))).toHaveLength(its.length - 1);
    expect(update).toHaveBeenCalledTimes(its.length - 1);
  });

  test("a new label goes on all of them, beside the ones each has", async () => {
    const { byNumber } = await go();
    const [a, b] = await pickTwo();
    const had = (await byNumber(a)).labels;
    await click(act_("Rótulo"));
    const dialog = screen().getByRole("dialog", { name: "Rótulo" });
    await act(async () => fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: "Launch" } }));
    await click(within(dialog).getByRole("checkbox", { name: /launch/ }));
    await click(within(dialog).getByRole("button", { name: "Pronto" }));
    await settle(6);
    expect((await byNumber(a)).labels).toEqual([...had, "launch"]);
    expect((await byNumber(b)).labels).toContain("launch");
  });

  test("a sprint is for the tasks of the project that has it, and says for how many", async () => {
    const day = (n: number) => localDay(new Date(Date.now() + n * 86_400_000));
    let sprint = "";
    const { byNumber } = await go({
      prepare: async (api) => {
        const project = await api.issues.createProject(ORG_ID, { name: "Storefront", color: "teal" });
        const made = await api.issues.saveSprints(ORG_ID, project.id, [
          { name: "Sprint 1", startDate: day(-1), days: 7 },
        ]);
        sprint = made[0]?.id as string;
        const [first] = (await api.issues.list(ORG_ID)).filter((i) => i.status === "todo");
        await api.issues.update(ORG_ID, first?.id as string, { projectId: project.id });
      },
    });
    await click(screen().getByRole("checkbox", { name: "Selecionar A fazer" }));
    const its = picked();
    await click(act_("Sprint"));
    expect(screen().getByText(`1 de ${its.length} tarefas`)).toBeTruthy();
    await click(screen().getByRole("menuitemcheckbox", { name: /^Sprint 1/ }));
    await settle(6);
    const now = await Promise.all(its.map(byNumber));
    expect(now.filter((i) => i.sprint?.id === sprint)).toHaveLength(1);
  });

  test("on one project's scale its own priorities are offered; mixed with others, the three levels", async () => {
    const SCALE: ProjectField = {
      id: "00000000-0000-7000-8000-0000000000f1",
      kind: "priority",
      name: "Priority",
      options: [
        { id: "p0", name: "Urgent", color: "rose", level: "high" },
        { id: "p1", name: "Usual", color: "amber", level: "normal" },
      ],
    };
    let mine = 0;
    await go({
      prepare: async (api, state) => {
        const project = await api.issues.createProject(ORG_ID, { name: "Storefront", color: "teal" });
        state.projectFields = { [project.id]: [SCALE] };
        const [first] = (await api.issues.list(ORG_ID)).filter((i) => i.status === "todo");
        mine = first?.number as number;
        await api.issues.update(ORG_ID, first?.id as string, { projectId: project.id });
      },
    });
    await click(boxOf(mine));
    await click(act_("Prioridade"));
    expect(screen().getByRole("menuitemcheckbox", { name: "Urgent" })).toBeTruthy();
    await press(screen().getByRole("menu"), "Escape");
    // Esc closed the menu, not the selection.
    expect(picked()).toEqual([mine]);
    await click(boxOf(rows().find((n) => n !== mine) as number));
    await click(act_("Prioridade"));
    expect(screen().queryByRole("menuitemcheckbox", { name: "Urgent" })).toBeNull();
    expect(screen().getByRole("menuitemcheckbox", { name: "Alta" })).toBeTruthy();
  });

  test("the ones that fail are said, go back as they were and stay picked", async () => {
    let bad = "";
    const { byNumber } = await go({
      change: (api) => {
        const update = api.issues.update;
        api.issues.update = async (orgId, id, patch) => {
          if (id === bad) throw Error("offline");
          return update(orgId, id, patch);
        };
      },
    });
    const [a, b] = await pickTwo();
    bad = (await byNumber(b)).id;
    await click(act_("Projeto"));
    await press(screen().getByRole("menu"), "Escape");
    await click(act_("Etapa"));
    await click(screen().getByRole("menuitemcheckbox", { name: /^Cancelada/ }));
    await settle(8);
    expect((await byNumber(a)).status).toBe("canceled");
    expect(picked()).toEqual([b]);
    expect(screen().getByText(/^1 falhou: /)).toBeTruthy();
  });

  test("deleting asks once, says how many, and they leave the list", async () => {
    const { api } = await go();
    const [a, b] = await pickTwo();
    const remove = spyOn(api.issues, "delete");
    await click(act_("Excluir"));
    const dialog = screen().getByRole("dialog", { name: "Apagar 2 tarefas?" });
    expect(remove).not.toHaveBeenCalled();
    await click(within(dialog).getByRole("button", { name: "Excluir" }));
    await settle(8);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(rows()).not.toContain(a);
    expect(rows()).not.toContain(b);
    expect(bar()).toBeNull();
  });

  test("on a narrow window the actions fold into one menu, which opens each one's choices", async () => {
    const { byNumber } = await go();
    await act(async () => wide(700));
    await settle(3);
    const [a, b] = await pickTwo();
    expect(within(bar() as HTMLElement).queryByRole("button", { name: "Etapa" })).toBeNull();
    await press(act_("Editar seleção"), "Enter");
    await click(screen().getByRole("menuitem", { name: "Etapa" }));
    await settle(5);
    await click(screen().getByRole("menuitemcheckbox", { name: "Feito" }));
    await settle(6);
    expect([(await byNumber(a)).status, (await byNumber(b)).status]).toEqual(["done", "done"]);
  });
});
