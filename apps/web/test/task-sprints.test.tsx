import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { IssuesView } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { localDay } from "@agenteschat/client/lib/sprints";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const press = async (el: HTMLElement, k: string) => {
  el.focus();
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(3);
};
const day = (n: number) => localDay(new Date(Date.now() + n * 86_400_000));
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-card]")].map((c) => Number(c.dataset.card));
const cardOf = (n: number) => document.querySelector<HTMLElement>(`[data-card="${n}"]`) as HTMLElement;
const panel = () => document.querySelector<HTMLElement>(".issue-slice") as HTMLElement;
const values = () =>
  [...panel().querySelectorAll(".issue-slice__value")].map((v) => [
    v.querySelector(".ac-row__title")?.textContent,
    Number(v.querySelector(".tabular")?.textContent),
  ]);
const group = (name: RegExp | string) => screen().getByRole("region", { name });

/** Two tasks in the current sprint, one in the last one and one in the next, of a project with four of a week. */
async function planned(view: Partial<IssuesView> = {}, search = "") {
  const state = seedState({ issuesView: { ...structuredClone(ISSUES_VIEW_DEFAULT), layout: "list", ...view } });
  const api = createFakeApi(state);
  const project = await api.issues.createProject(ORG_ID, { name: "EducUp", color: "teal" });
  const [, last, now, next] = await api.issues.saveSprints(ORG_ID, project.id, [
    { name: "Sprint 1", startDate: day(-15), days: 7 },
    { name: "Sprint 2", startDate: day(-8), days: 7 },
    { name: "Sprint 3", startDate: day(-1), days: 7 },
    { name: "Sprint 4", startDate: day(6), days: 7 },
  ]);
  const tasks = (await api.issues.list(ORG_ID)).filter((i) => i.status === "todo" || i.status === "in_progress");
  const [a, b, c, d] = tasks;
  if (!a || !b || !c || !d || !last || !now || !next) throw Error("seed");
  const put = (id: string, sprintId: string, over = {}) =>
    api.issues
      .update(ORG_ID, id, { projectId: project.id })
      .then(() => api.issues.update(ORG_ID, id, { sprintId, ...over }));
  await put(a.id, now.id, { assignees: [{ type: "agent", id: ADA_ID }] });
  await put(b.id, now.id, { assignees: [] });
  await put(c.id, last.id);
  await put(d.id, next.id);
  await renderApp(`/org/${ORG_ID}/issues${search}`, { api });
  await settle(8);
  return { state, api, project, last, now, next, a, b, c, d };
}

describe("tasks by sprint", () => {
  test("grouped by sprint in their order, the current one marked with its days, the tasks in none last", async () => {
    const { a, b, c } = await planned({ group: "sprint" });
    const names = [...document.querySelectorAll(".issues-group")].map((g) => g.getAttribute("aria-label"));
    expect(names).toEqual(["Sprint 2", "Sprint 3", "Sprint 4", "Sem sprint"]);
    const current = group("Sprint 3");
    expect(within(current).getByText("Atual")).toBeTruthy();
    expect([...current.querySelectorAll("[data-card]")].map((x) => Number(x.getAttribute("data-card"))).sort()).toEqual(
      [a.number, b.number].sort(),
    );
    expect(within(group("Sprint 2")).queryByText("Atual")).toBeNull();
    // Each task says its stage, which the groups no longer do, and not its sprint, which they do.
    expect(cardOf(c.number).querySelector('[data-fact="stage"]')?.textContent).toBeTruthy();
    expect(cardOf(c.number).querySelector('[data-fact="sprint"]')).toBeNull();
  });

  test("the filter keeps the sprints beside today, and a workspace with none isn't offered any", async () => {
    const { a, b, c } = await planned({ sprints: ["previous", "current"] });
    expect(rows().sort()).toEqual([a.number, b.number, c.number].sort());
    expect(cardOf(a.number).querySelector('[data-fact="sprint"]')?.textContent).toBe("Sprint 3");
    cleanup();
    await renderApp(`/org/${ORG_ID}/issues`, { api: createFakeApi(seedState()) });
    await settle(8);
    await click(screen().getByRole("button", { name: /^Exibição: / }));
    expect(screen().queryByRole("radio", { name: "Sprint" })).toBeNull();
  });

  test("a sprint that ends sends its unfinished tasks to another, with a way back", async () => {
    const { api, last, now, c } = await planned({ group: "sprint" });
    const sprintOf = async (n: number) => (await api.issues.get(ORG_ID, n)).sprint?.id;
    await press(screen().getByRole("button", { name: "Opções de Sprint 2" }), "Enter");
    await click(screen().getByRole("menuitem", { name: /^Sprint 3/ }));
    await settle(5);
    expect(await sprintOf(c.number)).toBe(now.id);
    expect(group("Sprint 3").querySelector(`[data-card="${c.number}"]`)).toBeTruthy();
    await click(screen().getByRole("button", { name: "Desfazer" }));
    await settle(5);
    expect(await sprintOf(c.number)).toBe(last.id);
  });

  test("a task's sprint changes on its page, and a new one starts in the current one", async () => {
    const { api, project, now, next, a } = await planned();
    await click(cardOf(a.number));
    const field = screen().getByRole("combobox", { name: "Sprint" });
    expect(field.textContent).toContain("Sprint 3");
    await press(field, "Enter");
    // The one that ended long ago isn't offered.
    expect(screen().queryByRole("option", { name: /Sprint 1/ })).toBeNull();
    await click(screen().getByRole("option", { name: /Sprint 4/ }));
    expect((await api.issues.get(ORG_ID, a.number)).sprint?.id).toBe(next.id);
    cleanup();
    await renderApp(`/org/${ORG_ID}/issues?project=${project.id}`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: /^Nova tarefa/ }));
    expect(screen().getByRole("button", { name: "Sprint: Sprint 3" })).toBeTruthy();
    await act(async () =>
      fireEvent.change(screen().getByRole("textbox", { name: "Título" }), { target: { value: "Planejada" } }),
    );
    await click(screen().getByRole("button", { name: /^Criar tarefa/ }));
    await settle(5);
    expect((await api.issues.list(ORG_ID)).find((i) => i.title === "Planejada")?.sprint?.id).toBe(now.id);
  });

  test("a project's sprints are added after the last one and saved together", async () => {
    const { api, project } = await planned({}, "");
    cleanup();
    await renderApp(`/org/${ORG_ID}/issues?project=${project.id}`, { api });
    await settle(8);
    await press(screen().getByRole("button", { name: "Mais opções" }), "Enter");
    await click(screen().getByRole("menuitem", { name: "Sprints" }));
    const dialog = screen().getByRole("dialog", { name: "Sprints de EducUp" });
    const shown = () =>
      within(dialog)
        .getAllByRole("textbox", { name: "Nome" })
        .map((i) => (i as HTMLInputElement).value);
    // The one before the last is folded away.
    expect(shown()).toEqual(["Sprint 2", "Sprint 3", "Sprint 4"]);
    await click(within(dialog).getByRole("button", { name: "Adicionar sprint" }));
    expect(shown().at(-1)).toBe("Sprint 5");
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    const [saved] = await api.issues.sprints(ORG_ID);
    expect(saved?.sprints.map((s) => s.name)).toEqual(["Sprint 1", "Sprint 2", "Sprint 3", "Sprint 4", "Sprint 5"]);
    expect(saved?.sprints.at(-1)).toMatchObject({ startDate: day(13), days: 7 });
  });
});

describe("the panel that splits the tasks", () => {
  test("lists who has tasks with how many, shows one person's, and all again", async () => {
    const { state, a } = await planned({ group: "sprint", slice: "assignee" });
    const every = rows();
    const before = values();
    const ada = before.find(([name]) => name === "Ada");
    expect(ada?.[1]).toBeGreaterThan(0);
    // A task several have counts for each.
    expect(before.reduce((n, [, count]) => n + Number(count), 0)).toBeGreaterThanOrEqual(every.length);
    const button = within(panel()).getByRole("button", { name: /^Ada/ });
    await click(button);
    expect(within(panel()).getByRole("button", { name: /^Ada/ }).getAttribute("aria-pressed")).toBe("true");
    expect(rows()).toHaveLength(ada?.[1] as number);
    expect(rows()).toContain(a.number);
    // The counts are the filters', not the value's.
    expect(values()).toEqual(before);
    await click(within(panel()).getByRole("button", { name: /^Ada/ }));
    expect(rows()).toEqual(every);
    // Only its field is kept for me; the value is the page's.
    expect(state.issuesView?.slice).toBe("assignee");
  });

  test("its field changes from its head, a value of another field is let go, and it closes", async () => {
    const { state } = await planned({ slice: "assignee" }, `?slice=assignee.agent:${ADA_ID}`);
    const sliced = rows().length;
    await press(within(panel()).getByRole("button", { name: "Responsável" }), "Enter");
    await click(screen().getByRole("menuitemcheckbox", { name: "Sprint" }));
    expect(state.issuesView?.slice).toBe("sprint");
    expect(rows().length).toBeGreaterThan(sliced);
    expect(values().map(([name]) => name)).toEqual(["Sprint 2", "Sprint 3", "Sprint 4", "Sem sprint"]);
    await press(within(panel()).getByRole("button", { name: "Sprint" }), "Enter");
    await click(screen().getByRole("menuitemcheckbox", { name: "Parar de dividir" }));
    expect(panel()).toBeNull();
    expect(state.issuesView?.slice).toBe("none");
  });

  test("values with no task show when asked", async () => {
    await planned({ slice: "priority", priorities: ["high"] });
    expect(values().map(([name]) => name)).toEqual(["Alta"]);
    await click(within(panel()).getByRole("button", { name: "Mostrar valores vazios" }));
    expect(values().map(([name]) => name)).toEqual(["Alta", "Normal", "Baixa"]);
  });
});
