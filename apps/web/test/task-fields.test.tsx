import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { IssuesView, ProjectField } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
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
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const cardOf = (n: number) => document.querySelector<HTMLElement>(`[data-card="${n}"]`) as HTMLElement;
const fact = (n: number, key: string) => cardOf(n).querySelector(`[data-fact="${key}"]`)?.textContent;
const groups = () => [...document.querySelectorAll(".issues-group")].map((g) => g.getAttribute("aria-label"));

const PRIORITY = "00000000-0000-7000-8000-0000000000f1";
const AREA = "00000000-0000-7000-8000-0000000000f2";
const FIELDS: ProjectField[] = [
  {
    id: PRIORITY,
    kind: "priority",
    name: "Priority",
    options: [
      { id: "low", name: "Low", color: "graphite", level: "low" },
      { id: "medium", name: "Medium", color: "amber", level: "normal" },
      { id: "hight", name: "Hight", color: "#e8730c", level: "high" },
      { id: "maximum", name: "Maximum", color: "rose", level: "high" },
    ],
  },
  {
    id: AREA,
    kind: "select",
    name: "Area",
    options: [
      { id: "app", name: "App", color: "rose" },
      { id: "web", name: "Web", color: "green" },
    ],
  },
  {
    id: "00000000-0000-7000-8000-0000000000f3",
    kind: "labels",
    name: "Labels",
    options: [
      { id: "bug", name: "Bug", color: "#d73a4a" },
      { id: "feature", name: "feature", color: "#0e8a16" },
    ],
  },
];

/** A project with GitHub's fields: one task at Maximum for the app, one at Hight, one with nothing. */
async function shared(view: Partial<IssuesView> = {}) {
  const state = seedState({ issuesView: { ...structuredClone(ISSUES_VIEW_DEFAULT), layout: "list", ...view } });
  const api = createFakeApi(state);
  const project = await api.issues.createProject(ORG_ID, { name: "EducUp", color: "teal" });
  state.projectFields = { [project.id]: FIELDS };
  const [a, b, c] = (await api.issues.list(ORG_ID)).filter((i) => i.status === "todo" || i.status === "in_progress");
  if (!a || !b || !c) throw Error("seed");
  for (const i of [a, b, c]) await api.issues.update(ORG_ID, i.id, { projectId: project.id });
  await renderApp(`/org/${ORG_ID}/issues?project=${project.id}`, { api });
  await settle(8);
  const choose = (id: string, fields: Record<string, string>) => api.issues.update(ORG_ID, id, { fields });
  return { state, api, project, a, b, c, choose };
}

describe("a GitHub project's own fields", () => {
  test("a task takes its project's priorities and areas by name, and says them on its card", async () => {
    const { api, a } = await shared();
    await click(cardOf(a.number));
    const pick = async (field: string, option: string) => {
      await press(screen().getByRole("combobox", { name: field }), "Enter");
      const options = screen()
        .getAllByRole("option")
        .map((o) => o.textContent);
      await click(screen().getByRole("option", { name: option }));
      return options;
    };
    // The most urgent first, as the workspace's three go.
    expect(await pick("Prioridade", "Maximum")).toEqual(["Maximum", "Hight", "Medium", "Low", "Sem Prioridade"]);
    await pick("Area", "App");
    const saved = await api.issues.get(ORG_ID, a.number);
    expect([saved.priority, saved.fields?.map((f) => f.value.name)]).toEqual(["high", ["Maximum", "App"]]);
    expect([fact(a.number, "priority"), fact(a.number, "fields")]).toEqual(["Maximum", "App"]);
  });

  test("grouped by priority on its board, the groups are the scale's; split by a field, its values", async () => {
    const { state } = await shared({ group: "priority", slice: `field:${AREA}` });
    expect(groups()).toEqual(["Sem Prioridade"]);
    const panel = document.querySelector<HTMLElement>(".issue-slice") as HTMLElement;
    await click(within(panel).getByRole("button", { name: "Mostrar valores vazios" }));
    expect([...panel.querySelectorAll(".ac-row__title")].map((v) => v.textContent)).toEqual(["App", "Web", "Sem Area"]);
    await click(screen().getByRole("button", { name: /^Exibição: / }));
    await press(screen().getByRole("combobox", { name: "Agrupar por" }), "Enter");
    await click(screen().getByRole("option", { name: "Area" }));
    expect(state.issuesView?.group).toBe(`field:${AREA}`);
    expect(groups()).toEqual(["Sem Area"]);
  });

  test("a new task starts at the scale's normal and sends what was chosen", async () => {
    const { api } = await shared();
    await click(screen().getByRole("button", { name: /^Nova tarefa/ }));
    expect(screen().getByRole("button", { name: "Prioridade: Medium" })).toBeTruthy();
    await press(screen().getByRole("button", { name: "Area" }), "Enter");
    await click(screen().getByRole("menuitemcheckbox", { name: "Web" }));
    await type(screen().getByRole("textbox", { name: "Título" }), "Com campos");
    await click(screen().getByRole("button", { name: /^Criar tarefa/ }));
    await settle(5);
    const made = (await api.issues.list(ORG_ID)).find((i) => i.title === "Com campos");
    expect(made?.fields?.map((f) => f.value.name)).toEqual(["Medium", "Web"]);
  });
});

describe("a task's labels", () => {
  test("picked from GitHub's and the tasks' own, made as they are typed, and taken off", async () => {
    const { api, a } = await shared();
    const labels = async () => (await api.issues.get(ORG_ID, a.number)).labels;
    await api.issues.update(ORG_ID, a.id, { labels: [] });
    await click(cardOf(a.number));
    await click(screen().getByRole("button", { name: /^Rótulos/ }));
    const dialog = screen().getByRole("dialog", { name: "Rótulos" });
    const input = within(dialog).getByRole("combobox");
    await act(async () => input.focus());
    await type(input, "bu");
    await click(screen().getByRole("option", { name: "Bug" }));
    expect(await labels()).toEqual(["bug"]);
    await type(input, "Área Nova");
    await click(screen().getByRole("option", { name: "Criar “área nova”" }));
    expect(await labels()).toEqual(["bug", "área nova"]);
    await click(within(dialog).getByRole("button", { name: "Remover o rótulo bug" }));
    expect(await labels()).toEqual(["área nova"]);
  });
});

describe("subtasks", () => {
  test("added by their title in the same project, taken out, and a task put under another", async () => {
    const { api, project, a, b } = await shared();
    await click(cardOf(a.number));
    const title = screen().getByRole("textbox", { name: "Título de uma nova subtarefa" });
    await type(title, "Primeiro passo");
    await click(within(title.closest("form") as HTMLElement).getByRole("button", { name: "Adicionar" }));
    await settle(5);
    const made = (await api.issues.list(ORG_ID)).find((i) => i.title === "Primeiro passo");
    expect([made?.parentIssueId, made?.project?.id]).toEqual([a.id, project.id]);
    await click(screen().getByRole("button", { name: `Tirar a #${made?.number} desta tarefa` }));
    expect((await api.issues.get(ORG_ID, made?.number as number)).parentIssueId).toBeNull();
    await press(screen().getByRole("combobox", { name: "Tarefa principal" }), "Enter");
    await click(screen().getByRole("option", { name: new RegExp(`^#${b.number} `) }));
    expect((await api.issues.get(ORG_ID, a.number)).parentIssueId).toBe(b.id);
  });
});
