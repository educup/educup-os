import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Issue, IssueSort, IssuesView } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element, init = {}) => {
  await act(async () => fireEvent.click(el, init));
  await settle(3);
};
const press = async (el: HTMLElement, key: string) => {
  el.focus();
  await act(async () => {
    fireEvent.keyDown(el, { key });
    fireEvent.keyUp(el, { key });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const go = async (over: Partial<IssuesView> = {}, change: (i: Issue, k: number) => Issue = (i) => i) => {
  const state = seedState({ issuesView: { ...structuredClone(ISSUES_VIEW_DEFAULT), layout: "list", ...over } });
  const api = createFakeApi(state);
  const list = api.issues.list;
  api.issues.list = async (orgId, filters) => (await list(orgId, filters)).map(change);
  await renderApp(`/org/${ORG_ID}/issues`, { api });
  await settle(8);
  const rules = () => (state.issuesView?.sorts ?? []).map((s: IssueSort) => `${s.by}${s.desc ? " desc" : ""}`);
  return { state, rules };
};
const head = (name: string) => screen().getByRole("button", { name });
const says = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;
const rows = (group: string) =>
  within(screen().getByRole("region", { name: group }))
    .getAllByRole("link", { name: /^#\d+/ })
    .map((l) => Number(l.getAttribute("data-card")));

describe("Tarefas ordered by several fields", () => {
  test("a press on a column's name orders by it, turns it round, then gives the board's order back", async () => {
    const { rules } = await go();
    const board = rows("A fazer");
    expect(board.length).toBeGreaterThan(1);
    const byTitle = async () => {
      await click(head("Tarefa"));
      return rows("A fazer");
    };
    const first = await byTitle();
    expect(rules()).toEqual(["title"]);
    expect(says(head("Tarefa"))).toBe("Crescente");
    expect(await byTitle()).toEqual([...first].reverse());
    expect(says(head("Tarefa"))).toBe("Decrescente");
    expect(await byTitle()).toEqual(board);
    expect(head("Tarefa").getAttribute("aria-pressed")).toBe("false");
    expect(says(head("Tarefa"))).toBeUndefined();
  });

  test("with Shift a column joins the order as its next rule, each name saying its place", async () => {
    const { state, rules } = await go({}, (i, k) => ({ ...i, priority: k % 2 ? "high" : "low" }));
    await click(head("Prioridade"));
    expect(head("Prioridade").querySelector(".issue-table__place")).toBeNull();
    await click(head("Tarefa"), { shiftKey: true });
    expect(rules()).toEqual(["priority desc", "title"]);
    expect(state.issuesView?.sort).toBe("priority");
    expect([head("Prioridade"), head("Tarefa")].map(says)).toEqual(["Decrescente, 1", "Crescente, 2"]);
    expect(head("Tarefa").querySelector(".issue-table__place")?.textContent).toBe("2");
    await click(head("Tarefa"), { shiftKey: true });
    expect(rules()).toEqual(["priority desc", "title desc"]);
    await click(head("Tarefa"), { shiftKey: true });
    expect(rules()).toEqual(["priority desc"]);
    // Without Shift, another column takes the place of them all.
    await click(head("Tarefa"), { shiftKey: true });
    await click(head("Prazo"));
    expect(rules()).toEqual(["due"]);
  });

  test("Display: the first field, then others, each with its direction and a way out", async () => {
    const { rules } = await go({ layout: "board" });
    await click(screen().getByRole("button", { name: /^Exibição: / }));
    const dialog = within(screen().getByRole("dialog", { name: "Exibição" }));
    const pick = async (select: HTMLElement, option: string) => {
      await press(select, "Enter");
      const offered = screen()
        .getAllByRole("option")
        .map((o) => o.textContent);
      await click(screen().getByRole("option", { name: option }));
      return offered;
    };
    const first = () => dialog.getByRole("combobox", { name: "Ordenar por" });
    // Manual: nothing to turn round, nothing to add to. No sprint in this workspace, none offered.
    expect(dialog.queryByRole("button", { name: "Depois por" })).toBeNull();
    expect(await pick(first(), "Responsável")).toEqual([
      "Manual",
      "Etapa",
      "Prioridade",
      "Prazo",
      "Atualizada",
      "Responsável",
      "Projeto",
      "Título",
      "Número",
      "Rótulo",
    ]);
    expect(rules()).toEqual(["assignee"]);
    await click(dialog.getByRole("button", { name: "Depois por" }));
    expect(rules()).toEqual(["assignee", "stage"]);
    // A field already in the order isn't offered again.
    const offered = await pick(dialog.getByRole("combobox", { name: "Depois por" }), "Prazo");
    expect(offered).not.toContain("Responsável");
    expect(offered).not.toContain("Manual");
    expect(rules()).toEqual(["assignee", "due"]);
    await click(dialog.getByRole("button", { name: "Prazo: Crescente" }));
    expect(rules()).toEqual(["assignee", "due desc"]);
    await click(dialog.getByRole("button", { name: "Remover Responsável" }));
    expect(rules()).toEqual(["due desc"]);
    await pick(first(), "Manual");
    expect(rules()).toEqual([]);
  });

  test("a view saved before there were rules opens in its order", async () => {
    await go({ sort: "due", sorts: undefined as never });
    expect(says(head("Prazo"))).toBe("Crescente");
  });
});
