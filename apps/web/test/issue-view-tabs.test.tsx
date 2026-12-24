import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { IssuesView, NamedIssuesView } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const A = "0198a000-0000-7000-8000-00000000000a";
const B = "0198a000-0000-7000-8000-00000000000b";
const look = (over: Partial<IssuesView> = {}): IssuesView => ({ ...structuredClone(ISSUES_VIEW_DEFAULT), ...over });
const named = (id: string, name: string, over: Partial<IssuesView> = {}, rest: Partial<NamedIssuesView> = {}) => ({
  id,
  projectId: null,
  name,
  private: false,
  view: look(over),
  mine: look(over),
  open: false,
  ...rest,
});

type Services = Awaited<ReturnType<typeof renderApp>>;
async function go(
  issueViews: NamedIssuesView[],
  search = "",
  change: (state: ReturnType<typeof seedState>) => void = () => {},
) {
  const state = seedState({ issueViews });
  change(state);
  const api = createFakeApi(state);
  const app = await renderApp(`/org/${ORG_ID}/issues${search}`, { api });
  await settle(6);
  return { state, api, app };
}
const tabs = () =>
  screen()
    .getAllByRole("tab")
    .map((t) => t.textContent);
const tab = (name: RegExp | string) => screen().getByRole("tab", { name });
const openTab = async (name: RegExp | string) => {
  // Radix chooses a tab at the press.
  await act(async () => void fireEvent.mouseDown(tab(name), { button: 0 }));
  await settle(6);
};
const chosen = () => screen().getByRole("tab", { selected: true }).textContent;
const search = (app: Services) => app.router.state.location.search as Record<string, unknown>;
const calls = (state: ReturnType<typeof seedState>, method: string) =>
  state.calls.filter((c) => c.method === `issues.${method}`).map((c) => c.args);
/** The list's column heads say it is a list; the board has none. */
const isList = () => screen().queryByRole("button", { name: "Prioridade", pressed: false }) !== null;
const menu = async (name: string) => {
  const trigger = screen().getByRole("button", { name: `Opções de ${name}` });
  await act(async () => {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu");
};

describe("the tabs of the tasks' views", () => {
  test("with none made, the person's own view is as it was and the address says nothing", async () => {
    const { app, state } = await go([], "", (s) => {
      s.issuesView = look({ layout: "list" });
    });
    expect(tabs()).toEqual(["Minha exibição"]);
    expect(isList()).toBe(true);
    expect(search(app).view).toBeUndefined();
    expect(calls(state, "openView")).toEqual([]);
  });

  test("one press switches, the address names the open one and Back returns", async () => {
    const { app, state } = await go([named(A, "Lista", { layout: "list" }), named(B, "Quadro")]);
    expect(tabs()).toEqual(["Minha exibição", "Lista", "Quadro"]);
    expect(chosen()).toBe("Minha exibição");
    expect(isList()).toBe(false);
    await openTab("Lista");
    expect(chosen()).toBe("Lista");
    expect(isList()).toBe(true);
    expect(search(app).view).toBe(A);
    expect(calls(state, "openView")).toEqual([[null, A]]);
    // Pressed and focused, it is still one page to go back from.
    await act(async () => app.router.history.back());
    await settle(6);
    expect(chosen()).toBe("Minha exibição");
    expect(isList()).toBe(false);
  });

  test("the last one opened here opens by itself, and a link to another one wins", async () => {
    const views = () => [named(A, "Lista", { layout: "list" }, { open: true }), named(B, "Quadro")];
    const { app } = await go(views());
    expect(chosen()).toBe("Lista");
    expect(search(app).view).toBe(A);
    cleanup();
    const other = await go(views(), `?view=${B}`);
    expect(chosen()).toBe("Quadro");
    expect(calls(other.state, "openView")).toEqual([[null, B]]);
  });

  test("a view that is gone, or was never theirs, opens their own without an error", async () => {
    const { app, state } = await go([named(A, "Lista", { layout: "list" })], `?view=${B}`);
    expect(chosen()).toBe("Minha exibição");
    expect(search(app).view).toBe("mine");
    expect(screen().queryByRole("alert")).toBeNull();
    // Someone else deletes the one that is open.
    await openTab("Lista");
    state.issueViews = [];
    await act(
      async () => void app.services.queryClient.invalidateQueries({ queryKey: ["org", ORG_ID, "issue-views"] }),
    );
    await settle(8);
    expect(tabs()).toEqual(["Minha exibição"]);
    expect(isList()).toBe(false);
    expect(screen().queryByRole("alert")).toBeNull();
  });

  test("a new one is made from what is on screen, and opens", async () => {
    const { app, state } = await go([], "", (s) => {
      s.issuesView = look({ layout: "list", group: "assignee" });
    });
    await click(screen().getByRole("button", { name: "Nova exibição" }));
    const dialog = screen().getByRole("dialog", { name: "Nova exibição" });
    const save = within(dialog).getByRole("button", { name: "Salvar" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByLabelText("Nome"), { target: { value: "  Por pessoa " } });
    await click(within(dialog).getByRole("checkbox", { name: "Só você" }));
    await click(save);
    await settle(6);
    expect(calls(state, "createView")).toEqual([
      [{ name: "Por pessoa", projectId: null, private: true, view: look({ layout: "list", group: "assignee" }) }],
    ]);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(chosen()).toContain("Por pessoa");
    expect(tab(/Só você/)).toBeTruthy();
    // Back is the view it was made from, also where the address named none.
    await act(async () => app.router.history.back());
    await settle(6);
    expect(chosen()).toBe("Minha exibição");
  });

  test("a change stays the person's until saved: the tab says so, and Discard takes it back", async () => {
    const { state } = await go([named(A, "Lista", { layout: "list" })], `?view=${A}`);
    const saves = () => screen().queryByRole("button", { name: "Salvar alterações" });
    expect(saves()).toBeNull();
    // Folding a group is never a change to the view.
    await click(screen().getByRole("button", { name: "Recolher A fazer" }));
    expect(calls(state, "keepView")).toHaveLength(1);
    expect(saves()).toBeNull();
    await click(screen().getByRole("button", { name: "Prioridade", pressed: false }));
    expect(tab(/Alterações não salvas/)).toBeTruthy();
    expect(state.issueViews?.[0]?.view.sort).toBe("manual");
    await click(screen().getByRole("button", { name: "Descartar" }));
    expect(saves()).toBeNull();
    expect(state.issueViews?.[0]?.mine.sort).toBe("manual");
    // The fold is still there.
    expect(state.issueViews?.[0]?.mine.collapsed).toHaveLength(1);
    await click(screen().getByRole("button", { name: "Prioridade", pressed: false }));
    await click(saves() as HTMLElement);
    expect(state.issueViews?.[0]?.view.sort).toBe("priority");
    expect(saves()).toBeNull();
    // The person's own view heard nothing of it.
    expect(state.calls.some((c) => c.method === "orgs.setIssuesView")).toBe(false);
  });

  test("the order alone changes a view: one more field after the same first one, saved or discarded whole", async () => {
    const urgent = { by: "priority" as const, desc: true };
    const due = { by: "due" as const, desc: false };
    const { state } = await go(
      [named(A, "Lista", { layout: "list", sort: "priority", sorts: [urgent] })],
      `?view=${A}`,
    );
    const view = () => state.issueViews?.[0];
    const addDue = async () => {
      const head = screen().getByRole("button", { name: /^Prazo/ });
      await act(async () => fireEvent.click(head, { shiftKey: true }));
      await settle(3);
    };
    await addDue();
    // The word older apps read is the same: the change is in the list of rules.
    expect(view()?.mine).toMatchObject({ sort: "priority", sorts: [urgent, due] });
    expect(view()?.view.sorts).toEqual([urgent]);
    expect(tab(/Alterações não salvas/)).toBeTruthy();
    await click(screen().getByRole("button", { name: "Descartar" }));
    expect(view()?.mine).toMatchObject({ sort: "priority", sorts: [urgent] });
    expect(screen().queryByRole("button", { name: "Salvar alterações" })).toBeNull();
    await addDue();
    await click(screen().getByRole("button", { name: "Salvar alterações" }));
    expect(view()?.view).toMatchObject({ sort: "priority", sorts: [urgent, due] });
    expect(screen().queryByRole("button", { name: "Salvar alterações" })).toBeNull();
    // The person's own order heard nothing of it.
    expect(state.issuesView?.sorts ?? []).toEqual([]);
  });

  test("opening another view ends the selection, and changing the open one keeps it", async () => {
    await go([named(A, "Lista", { layout: "list" }), named(B, "Outra", { layout: "list" })], `?view=${A}`);
    const bar = () => screen().queryByRole("toolbar", { name: "Itens selecionados" });
    const pickFirst = async () => click(screen().getAllByRole("checkbox", { name: /^Selecionar #/ })[0] as Element);
    await pickFirst();
    expect(bar()).toBeTruthy();
    await click(screen().getByRole("button", { name: "Prioridade", pressed: false }));
    expect(bar()).toBeTruthy();
    await openTab("Outra");
    expect(bar()).toBeNull();
    await pickFirst();
    await openTab("Minha exibição");
    expect(bar()).toBeNull();
  });

  test("a tab's menu: another name, a copy, its place, who sees it, and deleting asks first", async () => {
    const { state } = await go([named(A, "Lista", { layout: "list" }), named(B, "Quadro")], `?view=${A}`);
    expect(
      within(await menu("Lista"))
        .getByRole("menuitem", { name: "Mover para a esquerda" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await click(screen().getByRole("menuitem", { name: "Mover para a direita" }));
    expect(tabs()).toEqual(["Minha exibição", "Quadro", "Lista"]);
    await click(within(await menu("Lista")).getByRole("menuitemradio", { name: "Só você" }));
    expect(calls(state, "updateView").at(-1)).toEqual([A, { private: true }]);
    await click(within(await menu("Lista")).getByRole("menuitem", { name: "Renomear" }));
    const dialog = screen().getByRole("dialog", { name: "Renomear" });
    fireEvent.change(within(dialog).getByLabelText("Nome"), { target: { value: "Triagem" } });
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    expect(chosen()).toContain("Triagem");
    await click(within(await menu("Triagem")).getByRole("menuitem", { name: "Duplicar" }));
    await settle(6);
    expect(chosen()).toContain("Triagem (cópia)");
    await click(within(await menu("Triagem (cópia)")).getByRole("menuitem", { name: "Apagar" }));
    expect(calls(state, "deleteView")).toEqual([]);
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Apagar" }));
    await settle(6);
    expect(tabs().some((name) => name?.includes("cópia"))).toBe(false);
    expect(chosen()).toBe("Minha exibição");
  });

  test("many of them, the longest name open with something unsaved: all in the one row, reached with the arrows", async () => {
    const long = "Tudo o que espera resposta de um cliente antes de sexta-feira".slice(0, 60);
    const many = Array.from({ length: 12 }, (_, i) =>
      named(
        `0198a000-0000-7000-8000-0000000001${String(i).padStart(2, "0")}`,
        `Quadro ${i + 1}`,
        {},
        { private: i % 3 === 0 },
      ),
    );
    const { app } = await go(
      [
        named(
          A,
          long,
          { layout: "list" },
          { mine: look({ layout: "list", sort: "due", sorts: [{ by: "due", desc: false }] }) },
        ),
        ...many,
      ],
      `?view=${A}`,
    );
    expect(tabs()).toHaveLength(14);
    expect(screen().getByRole("button", { name: "Salvar alterações" })).toBeTruthy();
    // With tasks picked too, the bar that changes them stands with the tabs and the list's cells.
    await click(screen().getAllByRole("checkbox", { name: /^Selecionar #/ })[0] as Element);
    expect(screen().getByRole("toolbar", { name: "Itens selecionados" })).toBeTruthy();
    const open = screen().getByRole("tab", { selected: true });
    open.focus();
    await act(async () => void fireEvent.keyDown(open, { key: "ArrowRight" }));
    await settle(8);
    expect(document.activeElement?.textContent).toContain("Quadro 1");
    expect(search(app).view).toBe(many[0]?.id);
  });

  test("each project's board has its own tabs, and the tasks with no project have none", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const project = await api.issues.createProject(ORG_ID, { name: "Site", color: "teal" });
    state.issueViews = [named(A, "De todas"), named(B, "Do site", {}, { projectId: project.id })];
    const app = await renderApp(`/org/${ORG_ID}/issues?project=${project.id}`, { api });
    await settle(6);
    expect(tabs()).toEqual(["Minha exibição", "Do site"]);
    await openTab("Do site");
    expect(search(app)).toMatchObject({ project: project.id, view: B });
    await act(async () => void app.router.navigate({ to: ".", search: { project: "none" } as never }));
    await settle(6);
    expect(screen().queryAllByRole("tab")).toHaveLength(0);
  });

  test("who only reads tasks changes no shared view, but keeps their own", async () => {
    const { state } = await go([named(A, "Lista", { layout: "list" })], `?view=${A}`, (s) => {
      for (const o of s.me?.organizations ?? []) o.permissions = ["read"];
    });
    const items = within(await menu("Lista")).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Duplicar"]);
    await act(async () => void fireEvent.keyDown(screen().getByRole("menu"), { key: "Escape" }));
    await settle(3);
    await click(screen().getByRole("button", { name: "Prioridade", pressed: false }));
    expect(screen().queryByRole("button", { name: "Salvar alterações" })).toBeNull();
    expect(screen().getByRole("button", { name: "Descartar" })).toBeTruthy();
    await click(screen().getByRole("button", { name: "Nova exibição" }));
    const own = screen().getByRole("checkbox", { name: "Só você" });
    expect(own.getAttribute("aria-checked")).toBe("true");
    expect(own).toHaveProperty("disabled", true);
    expect(state.calls.some((c) => c.method === "issues.createView")).toBe(false);
  });
});
