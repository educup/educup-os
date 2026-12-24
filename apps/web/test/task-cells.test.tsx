import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { IssuesView } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const press = async (key: string) => {
  await act(async () => fireEvent.keyDown(document.activeElement as Element, { key }));
  await settle(2);
};
const list = (over: Partial<IssuesView> = {}): IssuesView => ({
  ...structuredClone(ISSUES_VIEW_DEFAULT),
  layout: "list",
  group: "assignee",
  ...over,
});
const go = async (view = list(), state = seedState()) => {
  state.issuesView = view;
  const api = createFakeApi(state);
  const app = await renderApp(`/org/${ORG_ID}/issues`, { api });
  await settle(8);
  return { ...app, api };
};
const link = (n: number) => document.querySelector(`[data-card="${n}"]`) as HTMLElement;
const row = (n: number) => link(n).closest("[data-slot]") as HTMLElement;
const cell = (n: number, name: string) => row(n).querySelector(`[data-cell="${name}"]`) as HTMLElement;
const first = () => Number(document.querySelector("[data-card]")?.getAttribute("data-card"));
const choice = (name: string | RegExp) => within(screen().getByRole("menu")).getByRole("menuitemcheckbox", { name });

describe("a task's fields in the list", () => {
  test("a press on the priority changes it there, and the task doesn't open", async () => {
    const { api, router } = await go();
    const n = first();
    const was = (await api.issues.get(ORG_ID, n)).priority;
    await click(cell(n, "priority"));
    const next = was === "low" ? "Alta" : "Baixa";
    await click(choice(next));
    expect((await api.issues.get(ORG_ID, n)).priority).toBe(was === "low" ? "high" : "low");
    expect(screen().queryByRole("menu")).toBeNull();
    expect(router.state.location.search).not.toHaveProperty("open");
  });

  test("the stage lists the board's columns, the one it is in marked", async () => {
    const { api } = await go();
    const n = first();
    await click(cell(n, "stage"));
    const items = within(screen().getByRole("menu")).getAllByRole("menuitemcheckbox");
    expect(items.filter((i) => i.getAttribute("aria-checked") === "true")).toHaveLength(1);
    const other = items.find((i) => i.getAttribute("aria-checked") !== "true") as HTMLElement;
    const before = (await api.issues.get(ORG_ID, n)).columnId;
    await click(other);
    expect((await api.issues.get(ORG_ID, n)).columnId).not.toBe(before);
  });

  test("the assignee opens the people to pick, each pick saved, the list left open", async () => {
    const { api } = await go(list({ group: "stage" }));
    const n = first();
    const had = (await api.issues.get(ORG_ID, n)).assignees.length;
    await click(cell(n, "assignee"));
    const dialog = screen().getByRole("dialog", { name: "Responsável" });
    const box = within(dialog)
      .getAllByRole("checkbox")
      .find((b) => b.getAttribute("aria-checked") !== "true") as HTMLElement;
    await click(box);
    expect((await api.issues.get(ORG_ID, n)).assignees).toHaveLength(had + 1);
    expect(screen().getByRole("dialog", { name: "Responsável" })).toBeTruthy();
  });

  test("the due date opens its month at once and takes a day", async () => {
    const { api } = await go();
    const n = first();
    await click(cell(n, "due"));
    const month = screen().getByRole("dialog", { name: "Escolher data" });
    const day = month.querySelector("[data-day]:not([data-outside])") as HTMLElement;
    await click(day);
    expect((await api.issues.get(ORG_ID, n)).dueDate).toBe(day.dataset.day as string);
    expect(screen().queryByRole("dialog", { name: "Escolher data" })).toBeNull();
  });

  test("the cells are off the Tab order: the arrows go into them, across and back out", async () => {
    await go();
    const n = first();
    expect(cell(n, "priority").tabIndex).toBe(-1);
    link(n).focus();
    await press("ArrowRight");
    const at = (document.activeElement as HTMLElement).dataset.cell;
    expect(at).toBeTruthy();
    await press("ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.cell).toBe(at as string);
    expect(row(n).contains(document.activeElement)).toBe(false);
    await press("ArrowUp");
    await press("Escape");
    expect(document.activeElement).toBe(link(n));
  });

  test("a column turned off has no cell, and neither has a field the task's project doesn't have", async () => {
    await go(list({ fields: { ...ISSUES_VIEW_DEFAULT.fields, due: false } }));
    const n = first();
    expect(cell(n, "due")).toBeNull();
    expect(cell(n, "sprint")).toBeNull();
    expect(cell(n, "fields")).toBeNull();
  });
});
