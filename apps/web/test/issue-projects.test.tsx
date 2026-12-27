import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  ApiError,
  applyIssueEvent,
  refreshGithubCards,
  UNREAD_REFRESH_MS,
  UNREAD_SPREAD_MS,
} from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { focusManager, QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** A kit Select (Radix): open it from the keyboard, then pick the option. */
async function pickOption(combobox: HTMLElement, option: RegExp | string) {
  combobox.focus();
  await act(async () => fireEvent.keyDown(combobox, { key: "Enter" }));
  await act(async () => fireEvent.click(screen().getByRole("option", { name: option })));
  await settle();
}

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const key = async (el: HTMLElement, k: string) => {
  el.focus();
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(3);
};
const cardOf = (n: number) => document.querySelector<HTMLElement>(`[data-card="${n}"]`) as HTMLElement;
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-card]")].map((c) => Number(c.dataset.card));
const facts = (el: HTMLElement) =>
  [...el.querySelectorAll(".issue-card__facts > .ac-factline__fact")].map((f) => f.textContent);
const title = () => screen().getByRole("heading", { level: 1 }).textContent;

/** The longest name a project takes: 80 characters, no space to wrap at for its first 40. */
const LONG = `${"Reestruturação".repeat(3)} do atendimento da Clínica Teo em 2026 e 2027`.slice(0, 80);

/**
 * Twenty projects, as a software house with a board per client has: one with the longest name, one archived, and the
 * fake's seven tasks spread over three of them, two left with none.
 */
async function withProjects() {
  const state = seedState();
  const api = createFakeApi(state);
  const make = (name: string, color: string) => api.issues.createProject(ORG_ID, { name, color });
  const clinic = await make("Clínica Teo", "teal");
  const bakery = await make("Padaria Lia", "amber");
  const long = await make(LONG, "violet");
  const old = await make("Acme 2025", "graphite");
  for (let k = 1; k <= 16; k++) await make(`Cliente ${String(k).padStart(2, "0")}`, "indigo");
  const tasks = await api.issues.list(ORG_ID, {});
  const put = async (number: number, projectId: string) => {
    const task = tasks.find((i) => i.number === number);
    if (task) await api.issues.update(ORG_ID, task.id, { projectId });
  };
  for (const n of [131, 129, 128]) await put(n, clinic.id);
  await put(132, bakery.id);
  await put(130, long.id);
  await put(127, old.id);
  await api.issues.updateProject(ORG_ID, old.id, { archived: true });
  return { state, api, clinic, bakery, long, old };
}

const go = async (api = createFakeApi(seedState()), search = "") => {
  const r = await renderApp(`/org/${ORG_ID}/issues${search}`, { api });
  await settle(8);
  return { ...r, api };
};
const chip = () =>
  document.querySelector<HTMLElement>(".ac-toolbar .issues-project-filter .ac-filter__trigger[aria-haspopup=listbox]");
const openChip = async () => {
  await click(chip() as HTMLElement);
  await settle(3);
  return document.querySelector<HTMLElement>(".ac-filter__menu") as HTMLElement;
};
const projectOf = (router: Awaited<ReturnType<typeof go>>["router"]) =>
  (router.state.location.search as { project?: string }).project;

describe("Tarefas: projects", () => {
  test("no project yet: the chip offers only Novo projeto, and the new one opens as its own board", async () => {
    const { api, router } = await go();
    expect(chip()?.textContent).toBe("Projeto");
    expect(facts(cardOf(131)).slice(0, 2)).toEqual(["#131", "produto"]);
    const menu = await openChip();
    expect(menu.querySelectorAll("[role=option]")).toHaveLength(0);
    expect(menu.querySelector(".ac-menu__separator")).toBeNull();
    await click(within(menu).getByRole("button", { name: "Novo projeto" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Novo projeto" });
    const create = within(dialog).getByRole("button", { name: "Criar projeto" });
    expect(create.hasAttribute("disabled")).toBe(true);
    // Seven colours, the first one no project wears already chosen.
    const swatches = within(within(dialog).getByRole("radiogroup", { name: "Cor" })).getAllByRole("radio");
    expect(swatches).toHaveLength(7);
    expect(swatches.map((s) => s.getAttribute("aria-checked"))).toEqual(["true", ...Array(6).fill("false")]);
    await click(swatches[5] as HTMLElement);
    await type(within(dialog).getByLabelText("Nome"), "  Mercado Ana ");
    await click(create);
    await settle(6);
    const made = (await api.issues.projects(ORG_ID)).projects;
    expect(made).toMatchObject([{ name: "Mercado Ana", color: "teal" }]);
    expect(screen().queryByRole("dialog", { name: "Novo projeto" })).toBeNull();
    // Its own board: its URL, its name as the title, nothing in it yet and one way to add.
    expect(projectOf(router)).toBe(made[0]?.id);
    expect(title()).toBe("Mercado Ana");
    // The dot is the title's own first glyph, so it stays with the first line of a name that wraps.
    expect(document.querySelector("h1.ac-pagehead__title > .ac-colordot:first-child")).toBeTruthy();
    expect(screen().getByText("Nenhuma tarefa neste projeto ainda.")).toBeTruthy();
    expect(cards()).toEqual([]);
  });

  test("the main board: each card says its project, the chip lists twenty with their open tasks, the archived last", async () => {
    const { api } = await withProjects();
    await go(api);
    expect(title()).toBe("Tarefas");
    // The dot and the name, right after the number. A task with no project says nothing.
    expect(facts(cardOf(131)).slice(0, 3)).toEqual(["#131", "Clínica Teo", "produto"]);
    expect(cardOf(131).querySelector('.ac-factline__fact[title="Projeto"] > .ac-colordot')).toBeTruthy();
    expect(facts(cardOf(130))[1]).toBe(LONG);
    expect(cardOf(126).querySelector('.ac-factline__fact[title="Projeto"]')).toBeNull();
    // An archived project's task keeps its label.
    expect(facts(cardOf(127))).toContain("Acme 2025");

    const menu = await openChip();
    const rows = [...menu.querySelectorAll<HTMLElement>("[role=option]")];
    const row = (name: string) => rows.find((r) => r.querySelector(".ac-filter__label")?.textContent === name);
    expect(rows).toHaveLength(21);
    // Past eight options the menu has a search.
    expect(within(menu).getByRole("searchbox", { name: "Projeto" })).toBeTruthy();
    expect(row("Clínica Teo")?.querySelector(".ac-countchip")?.textContent).toBe("3");
    expect(row("Padaria Lia")?.querySelector(".ac-countchip")?.textContent).toBe("1");
    expect(row(LONG)?.querySelector(".ac-countchip")?.textContent).toBe("1");
    expect(row("Cliente 07")?.querySelector(".ac-countchip")?.textContent).toBe("0");
    // The one closed task with none isn't counted. Done ones never are.
    expect(row("Sem projeto")?.querySelector(".ac-countchip")?.textContent).toBe("0");
    expect(row("Sem projeto")?.querySelector(".ac-colordot[data-none]")).toBeTruthy();
    expect(rows.at(-1)?.querySelector(".ac-filter__label")?.textContent).toBe("Acme 2025");
    expect(rows.at(-1)?.parentElement?.querySelector(".ac-menu__heading")?.textContent).toBe("Arquivados");
    expect(rows.at(-2)?.querySelector(".ac-filter__label")?.textContent).toBe("Sem projeto");
    expect(within(menu).getByRole("button", { name: "Novo projeto" })).toBeTruthy();
    await type(within(menu).getByRole("searchbox", { name: "Projeto" }), "padaria");
    expect(menu.querySelectorAll("[role=option]")).toHaveLength(1);
  });

  test("a project's board: only its tasks, its name as the title, no label on its cards, × back to everything", async () => {
    const { api, clinic } = await withProjects();
    const { router } = await go(api);
    const menu = await openChip();
    await click(within(menu).getByRole("option", { name: /^Clínica Teo/ }));
    await settle(8);
    expect(projectOf(router)).toBe(clinic.id);
    expect(title()).toBe("Clínica Teo");
    expect(cards().sort()).toEqual([128, 129, 131]);
    expect(facts(cardOf(131)).slice(0, 2)).toEqual(["#131", "produto"]);
    expect(screen().getByText("3 em aberto · 2 com agentes")).toBeTruthy();
    // The chip wears the project: its dot in place of the icon, its name, and a × beside it.
    expect(chip()?.textContent).toBe("Clínica Teo");
    expect(chip()?.querySelector(".ac-colordot")).toBeTruthy();
    expect(chip()?.querySelector("svg.ac-icon")).toBeNull();
    // The search still works, inside the project.
    await type(screen().getByRole("searchbox", { name: "Buscar tarefas" }), "#132");
    await settle(6);
    expect(cards()).toEqual([]);
    await type(screen().getByRole("searchbox", { name: "Buscar tarefas" }), "");
    await settle(6);
    await click(screen().getByRole("button", { name: "Limpar Projeto" }));
    await settle(8);
    expect(projectOf(router)).toBe("all");
    expect(title()).toBe("Tarefas");
    expect(cards()).toHaveLength(7);
  });

  test("a project's own link opens its board; Sem projeto is a board too; a link to a deleted one falls back", async () => {
    const { api, bakery } = await withProjects();
    await go(api, `?project=${bakery.id}`);
    expect(title()).toBe("Padaria Lia");
    expect(cards()).toEqual([132]);
    cleanup();
    await go(api, "?project=none");
    expect(title()).toBe("Sem projeto");
    expect(cards()).toEqual([126]);
    cleanup();
    const { router } = await go(api, "?project=00000000-0000-7000-8000-000000000000");
    expect(projectOf(router)).toBeUndefined();
    expect(title()).toBe("Tarefas");
    cleanup();
    // Anything that isn't a project's id never reaches the server.
    const gone = await go(api, "?project=tudo");
    expect(projectOf(gone.router)).toBeUndefined();
  });

  test("Nova tarefa on a project's board starts in it; the Projeto button changes it and makes a new one in place", async () => {
    const { api, clinic, bakery } = await withProjects();
    await go(api, `?project=${clinic.id}`);
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    const button = within(dialog).getByRole("button", { name: "Projeto: Clínica Teo" });
    expect(button.querySelector(".ac-colordot")).toBeTruthy();
    // The first control of the strip.
    expect(dialog.querySelector(".issue-new__props button")).toBe(button);
    await key(button, "Enter");
    const options = within(screen().getByRole("menu")).getAllByRole("menuitemcheckbox");
    // The projects in use (never an archived one), then none.
    expect(options).toHaveLength(20);
    expect(options.map((o) => o.textContent)).not.toContain("Acme 2025");
    expect(options.at(-1)?.textContent).toBe("Sem projeto");
    expect(options.find((o) => o.getAttribute("aria-checked") === "true")?.textContent).toBe("Clínica Teo");
    await click(within(screen().getByRole("menu")).getByRole("menuitemcheckbox", { name: "Padaria Lia" }));
    await settle(3);
    expect(within(dialog).getByRole("button", { name: "Projeto: Padaria Lia" })).toBeTruthy();
    await type(within(dialog).getByLabelText("Título"), "Pedido por encomenda");
    await click(within(dialog).getByRole("button", { name: "Criar tarefa" }));
    await settle(6);
    const created = (await api.issues.list(ORG_ID, { projectId: bakery.id })).map((i) => i.title);
    expect(created).toContain("Pedido por encomenda");

    // "Novo projeto" from the task: made in place, the task's form stays open with it chosen.
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const again = screen().getByRole("dialog", { name: "Nova tarefa" });
    await type(within(again).getByLabelText("Título"), "Vitrine de ofertas");
    await key(within(again).getByRole("button", { name: "Projeto: Clínica Teo" }), "Enter");
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Novo projeto" }));
    await settle(3);
    const fresh = screen().getByRole("dialog", { name: "Novo projeto" });
    await type(within(fresh).getByLabelText("Nome"), "Mercado Ana");
    await click(within(fresh).getByRole("button", { name: "Criar projeto" }));
    await settle(6);
    expect(screen().queryByRole("dialog", { name: "Novo projeto" })).toBeNull();
    expect((within(again).getByLabelText("Título") as HTMLInputElement).value).toBe("Vitrine de ofertas");
    expect(within(again).getByRole("button", { name: "Projeto: Mercado Ana" })).toBeTruthy();
  });

  test("the longest name: whole as the board's title and on Nova tarefa's button, never cut", async () => {
    const { api, long } = await withProjects();
    await go(api, `?project=${long.id}`);
    expect(title()).toBe(LONG);
    expect(LONG).toHaveLength(80);
    expect(cards()).toEqual([130]);
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    expect(within(dialog).getByRole("button", { name: `Projeto: ${LONG}` }).textContent).toBe(LONG);
    // The strip's buttons wrap their words, as its selects do.
    const css = await Bun.file(
      new URL("../../../packages/ui/src/styles/components.css", import.meta.url).pathname,
    ).text();
    const rule = css.split(".ac-props > * > .ac-btn--sm:not(.ac-btn--icon) {")[1]?.split("}")[0] ?? "";
    expect(rule).toContain("white-space: normal");
    expect(rule).toContain("overflow-wrap: anywhere");
    expect(rule).toContain("max-width: 100%");
  });

  test("on the main board Nova tarefa has no project until one is picked", async () => {
    const { api } = await withProjects();
    await go(api);
    await click(screen().getByRole("button", { name: "Nova tarefa" }));
    const dialog = screen().getByRole("dialog", { name: "Nova tarefa" });
    expect(within(dialog).getByRole("button", { name: "Projeto" })).toBeTruthy();
    await type(within(dialog).getByLabelText("Título"), "Avulsa");
    await click(within(dialog).getByRole("button", { name: "Criar tarefa" }));
    await settle(6);
    expect((await api.issues.list(ORG_ID, { projectId: "none" })).map((i) => i.title)).toContain("Avulsa");
  });

  test("the board's ⋯ on a project: edit, archive and delete; deleting keeps its tasks and goes back to everything", async () => {
    const { api, clinic } = await withProjects();
    const { router } = await go(api, `?project=${clinic.id}`);
    const more = () => screen().getByRole("button", { name: "Mais opções" });
    await key(more(), "Enter");
    expect(
      within(screen().getByRole("menu"))
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Adicionar coluna", "Editar projeto", "Sprints", "Arquivar projeto", "Excluir projeto"]);
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar projeto" }));
    await settle(3);
    const edit = screen().getByRole("dialog", { name: "Editar projeto" });
    expect((within(edit).getByLabelText("Nome") as HTMLInputElement).value).toBe("Clínica Teo");
    expect(within(edit).getByRole("radio", { name: /teal/ }).getAttribute("aria-checked")).toBe("true");
    await type(within(edit).getByLabelText("Nome"), "Clínica Teo e Filhos");
    await click(within(edit).getByRole("button", { name: "Salvar" }));
    await settle(8);
    expect(title()).toBe("Clínica Teo e Filhos");

    // Archived: its board and its tasks stay and say so, and it takes no new task.
    await key(more(), "Enter");
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Arquivar projeto" }));
    await settle(8);
    expect((await api.issues.projects(ORG_ID)).projects.find((p) => p.id === clinic.id)?.archived).toBe(true);
    expect(cards().sort()).toEqual([128, 129, 131]);
    expect(document.querySelector(".ac-pagehead__count")?.textContent).toContain("· Arquivado");
    expect(screen().queryByRole("button", { name: /^Nova tarefa/ })).toBeNull();
    await key(more(), "Enter");
    expect(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Desarquivar projeto" })).toBeTruthy();

    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Excluir projeto" }));
    await settle(3);
    const confirm = screen().getByRole("dialog", { name: "Excluir o projeto Clínica Teo e Filhos?" });
    expect(confirm.textContent).toContain("As tarefas dele continuam, sem projeto.");
    await click(within(confirm).getByRole("button", { name: "Excluir projeto" }));
    await settle(8);
    expect(projectOf(router)).toBe("all");
    expect(title()).toBe("Tarefas");
    expect(cards()).toHaveLength(7);
    expect(facts(cardOf(131)).slice(0, 2)).toEqual(["#131", "produto"]);
  });

  test("who can't create tasks sees the projects and their boards, and nothing to make or change one", async () => {
    const { state, api, clinic } = await withProjects();
    const org = state.me?.organizations[0];
    if (org) org.permissions = ["read"];
    await go(api, `?project=${clinic.id}`);
    expect(title()).toBe("Clínica Teo");
    const menu = await openChip();
    expect(menu.querySelectorAll("[role=option]")).toHaveLength(21);
    expect(within(menu).queryByRole("button", { name: "Novo projeto" })).toBeNull();
    await key(screen().getByRole("button", { name: "Mais opções" }), "Enter");
    expect(
      within(screen().getByRole("menu"))
        .getAllByRole("menuitem")
        .map((m) => m.textContent),
    ).toEqual(["Adicionar coluna"]);
  });

  test("no project and no right to make one: no project chip", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.permissions = ["read"];
    await go(createFakeApi(state));
    expect(chip()).toBeNull();
    expect(screen().getByRole("button", { name: "Filtro" })).toBeTruthy();
  });

  test("the task's dialog: Projeto is the strip's first field, with the task's own archived project still named", async () => {
    const { api, clinic } = await withProjects();
    await go(api, "?open=127");
    const dialog = screen().getByRole("dialog");
    const strip = dialog.querySelector(".issue-props") as HTMLElement;
    const field = within(strip).getByRole("combobox", { name: "Projeto" });
    expect(strip.querySelector("[role=combobox]")).toBe(field);
    expect(field.textContent).toBe("Acme 2025");
    await key(field, "Enter");
    const options = within(screen().getByRole("listbox")).getAllByRole("option");
    // The nineteen in use, its own archived one, none, and a new one past a line.
    expect(options).toHaveLength(22);
    expect(options.map((o) => o.textContent)).toContain("Acme 2025");
    expect(options.slice(-2).map((o) => o.textContent)).toEqual(["Sem projeto", "Novo projeto"]);
    await click(within(screen().getByRole("listbox")).getByRole("option", { name: "Clínica Teo" }));
    await settle(6);
    expect((await api.issues.get(ORG_ID, 127)).project?.id).toBe(clinic.id);
    await key(within(strip).getByRole("combobox", { name: "Projeto" }), "Enter");
    await click(within(screen().getByRole("listbox")).getByRole("option", { name: "Sem projeto" }));
    await settle(6);
    expect((await api.issues.get(ORG_ID, 127)).project).toBeNull();
    // With none it leaves the strip: "Adicionar" sets one.
    expect(within(strip).queryByRole("combobox", { name: "Projeto" })).toBeNull();
    await key(within(strip).getByRole("button", { name: "Adicionar" }), "Enter");
    await key(
      within(screen().getByRole("menu", { name: "Adicionar" })).getByRole("menuitem", { name: "Projeto" }),
      "Enter",
    );
    await settle(3);
    await click(screen().getByRole("menuitem", { name: "Clínica Teo" }));
    await settle(6);
    expect((await api.issues.get(ORG_ID, 127)).project?.id).toBe(clinic.id);
    expect(within(strip).getByRole("combobox", { name: "Projeto" }).textContent).toBe("Clínica Teo");
  });

  test("on a project's board a task moved to another project stays open, and a link to one outside it opens", async () => {
    const { api, clinic, bakery } = await withProjects();
    await go(api, `?project=${clinic.id}&open=131`);
    const strip = () => screen().getByRole("dialog").querySelector(".issue-props") as HTMLElement;
    await key(within(strip()).getByRole("combobox", { name: "Projeto" }), "Enter");
    await click(within(screen().getByRole("listbox")).getByRole("option", { name: "Padaria Lia" }));
    await settle(8);
    expect((await api.issues.get(ORG_ID, 131)).project?.id).toBe(bakery.id);
    expect(cards().sort()).toEqual([128, 129]);
    expect(within(strip()).getByRole("combobox", { name: "Projeto" }).textContent).toBe("Padaria Lia");
    cleanup();
    await go(api, `?project=${clinic.id}&open=126`);
    expect(within(strip()).queryByRole("combobox", { name: "Projeto" })).toBeNull();
  });

  test("the list shows the project too, and Exibição's Projeto toggle takes it off the cards", async () => {
    const { state, api } = await withProjects();
    state.issuesView = { ...structuredClone(ISSUES_VIEW_DEFAULT), layout: "list" };
    await go(api);
    expect(cardOf(131).classList.contains("issue-list__row")).toBe(true);
    expect(facts(cardOf(131))[1]).toBe("Clínica Teo");
    await click(screen().getByRole("button", { name: "Exibição: Lista · Etapa" }));
    await settle(2);
    const display = screen().getByRole("dialog", { name: "Exibição" });
    const toggle = within(display).getByRole("button", { name: "Projeto" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await click(toggle);
    await settle(5);
    expect(state.issuesView?.fields.project).toBe(false);
    expect(facts(cardOf(131))[1]).toBe("produtoagendamento");
  });
});

const github = () => screen().queryByRole("button", { name: /^GitHub/ });
const githubState = () => github()?.querySelector<HTMLElement>("[data-state]")?.dataset.state;

test("GitHub's mark before the projects' chip: each state by its shape, its name and its tip, and what it opens", async () => {
  const { api, clinic, bakery } = await withProjects();
  let status: unknown = { state: "active", failures: 0, repositories: [] };
  api.issues.teamBoard = async (_, id) => ({ status: id === clinic.id ? status : null }) as never;
  await go(api);
  // None with every task on screen, but its room is there for who may connect a project.
  expect(github()).toBeNull();
  expect(document.querySelector(".ac-toolbar .project-github + .issues-project-filter")).toBeTruthy();
  const shapes = new Set<string | null | undefined>();
  const at = async (id: string, state: string, name: string) => {
    cleanup();
    await go(api, `?project=${id}`);
    expect(githubState()).toBe(state);
    expect(github()?.getAttribute("aria-label")).toBe(name);
    expect(github()?.getAttribute("title") ?? name).toBe(name);
    expect(document.querySelector(".project-github + .issues-project-filter")).toBeTruthy();
    shapes.add(github()?.querySelector(".project-github__state path")?.getAttribute("d"));
  };
  await at(clinic.id, "working", "GitHub · Ativo · Sincronizar nos dois sentidos");
  status = { state: "paused", failures: 0, repositories: [] };
  await at(clinic.id, "paused", "GitHub · Pausado · Sincronizar nos dois sentidos");
  status = { state: "active", failures: 3, repositories: [] };
  await at(
    clinic.id,
    "attention",
    "GitHub · Verifique o acesso e a configuração do projeto antes de tentar novamente. · Sincronizar nos dois sentidos",
  );
  await at(bakery.id, "off", "GitHub · Não conectado ao GitHub");
  expect(shapes.size).toBe(4);
  // What the banner had, and the way to its settings.
  await click(github() as HTMLElement);
  await settle(3);
  const card = screen().getByRole("dialog", { name: "GitHub" });
  expect(within(card).getByRole("status").textContent).toBe("Não conectado ao GitHub");
  await click(within(card).getByRole("button", { name: "Configurar sincronização com GitHub" }));
  await settle(4);
  expect(screen().queryByRole("dialog", { name: "GitHub" })).toBeNull();
  expect(screen().getByRole("dialog", { name: "Padaria Lia" })).toBeTruthy();
});

test("GitHub's mark is for who had the banner: who may connect it, or who sees the project's private board", async () => {
  const { state, api, clinic } = await withProjects();
  const org = state.me?.organizations[0];
  if (org) org.permissions = ["read", "post"];
  await go(api, `?project=${clinic.id}`);
  expect(document.querySelector(".project-github")).toBeNull();
  cleanup();
  api.issues.privateBoard = async () =>
    ({
      board: {
        state: "active",
        mode: "inbound",
        items: [
          { id: "1", title: "Fixture", repository: "example/one", url: "https://example.com/1", status: null },
          { id: "2", title: "Fixture", repository: "example/one", url: "https://example.com/2", status: null },
        ],
      },
      connection: null,
    }) as never;
  await go(api, `?project=${clinic.id}`);
  expect(github()?.getAttribute("aria-label")).toBe("GitHub · Ativo · Atualizar do GitHub · example/one");
  await click(github() as HTMLElement);
  await settle(3);
  const card = screen().getByRole("dialog", { name: "GitHub" });
  expect(
    within(card)
      .getAllByRole("listitem")
      .map((r) => r.textContent),
  ).toEqual(["example/one"]);
  expect(within(card).queryByRole("button")).toBeNull();
});

test("a project's GitHub mark and empty board wait for GitHub's answer", async () => {
  const { api } = await withProjects();
  const empty = await api.issues.createProject(ORG_ID, { name: "Sem tarefas", color: "teal" });
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  api.issues.privateBoard = async () => {
    await answered;
    return { board: null, connection: null };
  };
  await go(api, `?project=${empty.id}`);
  // Not "not connected" nor "no tasks" before GitHub says so.
  expect(screen().queryByText("Não conectado ao GitHub")).toBeNull();
  expect(screen().queryByText("Nenhuma tarefa neste projeto ainda.")).toBeNull();
  expect(githubState()).toBe("loading");
  expect(github()?.getAttribute("aria-label")).toBe("GitHub · Carregando…");
  await act(async () => answer());
  await settle(6);
  expect(github()?.getAttribute("aria-label")).toBe("GitHub · Não conectado ao GitHub");
  expect(screen().getByText("Nenhuma tarefa neste projeto ainda.")).toBeTruthy();
});

test("GitHub project picks use names, discard stale previews and isolate private views", async () => {
  const { api, clinic } = await withProjects();
  api.githubApp.info = async () => ({
    installable: true,
    installations: [
      {
        id: "app",
        installationId: 10,
        accountLogin: "fixture-org",
        accountType: "Organization",
        repositorySelection: "selected",
        suspended: false,
        createdAt: "2026-01-01",
      },
    ],
  });
  api.issues.manageProject = async () => ({ status: null });
  api.issues.discoverProjects = async () => ({
    projects: [{ id: "project", number: 5, title: "Board" }],
    repositories: [{ id: "a", name: "fixture-org/sample" }],
    fields: [],
  });
  let writes = 0;
  api.issues.projectTitles = async (_, id, input) => {
    expect(id).toBe(clinic.id);
    expect(input.destinations).toEqual(["a"]);
    expect(input.remoteProject).toBe("project");
    if (input.confirmImport) writes++;
    expect(input.mode).toBe("once");
    return {
      items: [{ fields: { title: "Sample preview" } }],
      changes: ["create"],
      excluded: 2,
      preview: "a".repeat(64),
    };
  };
  let privateTitle = "Private fixture";
  const url = "https://github.com/fixture-org/hidden/issues/1";
  const updates: unknown[] = [];
  let denied = false;
  api.issues.privateProject = async (_, __, input) => {
    if (denied) throw Error("private information");
    if (!input.number) return { projects: [{ id: "secret", number: 8, title: "Secret" }], items: [] };
    if (!input.cursor) return { projects: [], items: [], next: "second" };
    return {
      projects: [],
      items: [
        { id: "one", title: privateTitle, repository: "fixture-org/hidden", url, status: null, editable: true },
        { id: "two", title: "Read only", repository: "fixture-org/hidden", url: url + "2", status: null },
      ],
    };
  };
  api.issues.updatePrivateProjectTitle = async (org, id, input) => {
    updates.push([org, id, input]);
    if (updates.length > 1) {
      denied = true;
      throw Error("private information");
    }
    privateTitle = input.title;
    return { updated: true };
  };
  await go(api, `?project=${clinic.id}`);
  await key(screen().getByRole("button", { name: "Mais opções" }), "Enter");
  await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar projeto" }));
  await settle(4);
  const edit = within(screen().getByRole("dialog", { name: "Editar projeto" }));
  async function choose(label: string, index = 0) {
    const button = edit.getAllByText(label)[index];
    if (!button) throw Error(label);
    await click(button);
    await settle(5);
  }
  await choose("Conectar ao GitHub Projects");
  // The only organization opens by itself.
  await choose("Board #5");
  await choose("Mapeamento de campos");
  const parentChoice = "Nos dois sentidos · Só issues públicas vinculadas";
  const peopleChoice = "Nos dois sentidos · Só membros verificados";
  expect(edit.queryByText(parentChoice)).toBeNull();
  await choose("Sincronizar nos dois sentidos");
  const selected = (label: string) => edit.getByText(label).closest("[role=radio]")?.getAttribute("aria-checked");
  expect(selected(parentChoice)).toBe("false");
  expect(selected(peopleChoice)).toBe("false");
  await choose(parentChoice);
  expect(selected(parentChoice)).toBe("true");
  expect(selected(peopleChoice)).toBe("false");
  await choose(peopleChoice);
  expect(selected(peopleChoice)).toBe("true");
  await choose("Importar uma vez");
  expect(edit.queryByText(peopleChoice)).toBeNull();
  await choose("Ver alterações");
  expect(edit.getByText(/Criar tarefa no espaço × 1 · Ignorados × 2/)).toBeTruthy();
  expect(edit.getByText(/Criar tarefa no espaço · Sample preview/)).toBeTruthy();
  await choose("fixture-org/sample");
  expect(edit.queryByText(/Sample preview/)).toBeNull();
  await choose("Escolher outro projeto");
  await choose("🔒 Secret #8");
  await choose("Mais issues");
  expect(edit.getByText("Private fixture")).toBeTruthy();
  expect(edit.getAllByText("Editar título da issue")).toHaveLength(1);
  await choose("Editar título da issue");
  const field = () => edit.getByRole("textbox", { name: "Novo título" });
  await type(field(), "  Changed title  ");
  await choose("Revisar alteração");
  expect(edit.getByText((text) => text.includes(url) && text.includes("“Changed title”"))).toBeTruthy();
  expect(updates).toHaveLength(0);
  await choose("Atualizar no GitHub");
  expect(updates).toEqual([
    [
      ORG_ID,
      clinic.id,
      {
        installation: "10",
        remoteProject: "secret",
        number: 8,
        cursor: "second",
        issueId: "one",
        expectedTitle: "Private fixture",
        title: "Changed title",
        url,
        confirm: true,
      },
    ],
  ]);
  expect(edit.getByText("Changed title")).toBeTruthy();
  await choose("Editar título da issue");
  await type(field(), "Stale");
  await choose("Revisar alteração");
  try {
    await act(async () => {
      focusManager.setFocused(false);
    });
    expect(edit.getByText("Atualizar no GitHub")).toBeTruthy();
  } finally {
    await act(async () => {
      focusManager.setFocused(undefined);
    });
  }
  await settle(5);
  expect(edit.getByText("Atualizar no GitHub")).toBeTruthy();
  await choose("Escolher outro projeto");
  expect(edit.queryByText("Changed title")).toBeNull();
  await choose("🔒 Secret #8");
  await choose("Mais issues");
  await choose("Editar título da issue");
  expect((field() as HTMLInputElement).value).toBe("Changed title");
  await type(field(), "Rejected");
  await choose("Revisar alteração");
  await choose("Atualizar no GitHub");
  expect(updates).toHaveLength(2);
  expect(edit.queryByText("Changed title")).toBeNull();
  expect(edit.queryByText("private information")).toBeNull();
  expect(edit.getByText(/Não foi possível confirmar a alteração/)).toBeTruthy();
  const commands: string[] = [];
  api.issues.manageProject = async (_, id, input) => {
    expect(id).toBe(clinic.id);
    commands.push(input.action);
    return {
      status: {
        mode: "inbound",
        state: "active",
        version: 1,
        lastSuccess: null,
        failures: 0,
        pending: false,
        queued: commands.includes("sync"),
        remoteProject: "project",
        number: 5,
        draftTaskIds: [],
        mappings: {},
        destinations: ["a"],
        activity: [{ origin: "remote", checkpoint: "done", createdAt: "2026-01-01T00:00:00Z" }],
      },
    };
  };
  // Leaving the private board reads the organization again: its running connection shows.
  await choose("Escolher outro projeto");
  await choose("Solicitar sincronização");
  expect(commands).toEqual(["status", "sync", "status"]);
  expect(edit.getByText(/Sincronização pendente/)).toBeTruthy();
  expect(edit.queryByText(/ · GitHub · /)).toBeNull();
  await choose("Atividade de sincronização");
  expect(edit.getByText(/ · GitHub · /)).toBeTruthy();
  expect(writes).toBe(0);
});

test("private project setup defaults to GitHub access and exposes the verified board outside settings", async () => {
  const { api, clinic } = await withProjects();
  api.githubApp.info = async () => ({
    installable: true,
    installations: [
      {
        id: "app",
        installationId: 10,
        accountLogin: "sample",
        accountType: "Organization",
        repositorySelection: "selected",
        suspended: false,
        createdAt: "2026-01-01",
      },
    ],
  });
  api.issues.manageProject = async () => ({ status: null });
  api.issues.discoverProjects = async () => ({ projects: [], repositories: [], fields: [] });
  api.issues.privateProject = async (_, __, input) =>
    input.number
      ? { projects: [], items: [], destinations: [{ id: "R", name: "sample/repo" }] }
      : { projects: [{ id: "P", title: "Protected", number: 4 }], items: [] };
  api.issues.projectCounts = async (_, __, input) => {
    expect(input.scope).toEqual({ kind: "active" });
    expect(input.private).toBe(true);
    return { total: 1024, included: 1, excluded: 1023, past: 15 };
  };
  const changes: unknown[] = [];
  api.issues.privateBoard = async (_, __, input) => {
    if ("read" in input)
      return {
        board: changes.length
          ? {
              mode: "once",
              audience: "github",
              agents: "inherit",
              items: [
                {
                  id: "I",
                  title: "Verified title",
                  url: "https://github.com/sample/repo/issues/1",
                  repository: "sample/repo",
                  status: null,
                },
              ],
            }
          : null,
      };
    if ("confirm" in input) changes.push(input);
    return { board: null };
  };
  await go(api, `?project=${clinic.id}`);
  await key(screen().getByRole("button", { name: "Mais opções" }), "Enter");
  await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar projeto" }));
  await settle(4);
  const dialog = within(screen().getByRole("dialog", { name: "Editar projeto" }));
  for (const label of ["Conectar ao GitHub Projects", "🔒 Protected #4", "sample/repo", "Contar issues"]) {
    await click(dialog.getByText(label));
    await settle(5);
  }
  // The board's live view is read again (each minute it stays open), briefly absent meanwhile: the count and the
  // confirmation stay.
  const live = JSON.stringify(["projects", clinic.id, { installation: "10", number: 4, remoteProject: "P" }]);
  await act(async () => refreshGithubCards(ORG_ID, live));
  await settle(5);
  await click(dialog.getByText("Confirmar todas as páginas e os repositórios selecionados"));
  await settle(5);
  expect(changes).toEqual([
    {
      installation: "10",
      number: 4,
      remoteProject: "P",
      mode: "once",
      audience: "github",
      members: [],
      scope: { kind: "active" },
      repositories: ["R"],
      agents: "inherit",
      confirm: true,
    },
  ]);
  expect(screen().getByText("Verified title")).toBeTruthy();
});

test("a project holding a private board shows its connection, not boards to pick", async () => {
  const { api, clinic } = await withProjects();
  api.githubApp.info = async () => ({
    installable: true,
    installations: [
      {
        id: "app",
        installationId: 10,
        accountLogin: "sample",
        accountType: "Organization",
        repositorySelection: "selected",
        suspended: false,
        createdAt: "2026-01-01",
      },
    ],
  });
  api.issues.manageProject = async () => ({ status: null });
  api.issues.discoverProjects = async () => ({ projects: [], repositories: [], fields: [] });
  api.issues.privateProject = async () => ({ projects: [{ id: "P", title: "Protected", number: 4 }], items: [] });
  api.issues.privateBoard = async (_, __, input) =>
    "action" in input && input.action === "status"
      ? {
          board: null,
          connection: {
            revision: crypto.randomUUID(),
            state: "completed",
            mode: "once",
            audience: "github",
            agents: "inherit",
            failed: false,
          },
        }
      : { board: null };
  await go(api, `?project=${clinic.id}`);
  await key(screen().getByRole("button", { name: "Mais opções" }), "Enter");
  await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar projeto" }));
  await settle(4);
  const dialog = within(screen().getByRole("dialog", { name: "Editar projeto" }));
  await click(dialog.getByText("Conectar ao GitHub Projects"));
  await settle(8);
  expect(dialog.getByText("Desconectar e excluir a cópia privada")).toBeTruthy();
  expect(dialog.queryByText("Projetos privados")).toBeNull();
  expect(dialog.queryByText("🔒 Protected #4")).toBeNull();
});

for (const path of ["connect", "create", "local only"] as const)
  test("New project · " + path, async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (path === "local only" && org) org.permissions = ["read", "post"];
    const api = createFakeApi(state);
    api.githubApp.info = async () => ({
      installable: true,
      installations: [
        {
          id: "app",
          installationId: 10,
          accountLogin: "sample",
          accountType: "Organization",
          repositorySelection: "selected",
          suspended: false,
          createdAt: "2026-01-01",
        },
      ],
    });
    api.issues.manageProject = async () => ({ status: null });
    api.issues.discoverProjects = async () => ({
      projects: [{ id: "P", title: "Board", number: 5 }],
      repositories: [{ id: "R", name: "sample/demo" }],
      fields: [],
    });
    const calls: unknown[] = [];
    let scans = 0;
    const first = Promise.withResolvers<void>();
    api.issues.projectCounts = async (_, __, input) => {
      if (++scans === 1) await first.promise;
      if (scans === 2) throw new ApiError(429, "rate_limited", "slow down");
      expect(input.private).toBe(false);
      expect(input.destinations).toEqual(["R"]);
      return { total: 1009, included: 1, excluded: 1008, past: 17 };
    };
    api.issues.createGitHubProject = async (_, id, input) => {
      calls.push([id, input]);
      if (calls.length === 1) throw Error("offline");
      return { stage: "ready", id: "P", number: 5 };
    };
    await go(api);
    await click(within(await openChip()).getByRole("button", { name: "Novo projeto" }));
    await settle(4);
    const dialog = within(screen().getByRole("dialog"));
    if (path === "local only") {
      expect(dialog.queryByText("Criar projeto no GitHub")).toBeNull();
      expect(dialog.queryByText("Conectar projeto do GitHub")).toBeNull();
      expect(dialog.getByLabelText("Nome")).toBeTruthy();
      return;
    }
    await click(
      dialog.getByRole("radio", { name: path === "create" ? /Criar projeto no GitHub/ : /Conectar projeto do GitHub/ }),
    );
    await settle(5);
    await type(dialog.getByLabelText("Nome"), "Pilot");
    if (path === "create") {
      // The only organization is already the destination: nothing to pick but the visibility.
      expect(dialog.getByRole("combobox", { name: "Organização do GitHub" }).textContent).toContain("sample");
      const visibility = dialog.getByRole("combobox", { name: "Visibilidade no GitHub" });
      expect(visibility.textContent).toContain("Privado");
      expect(dialog.getByRole("button", { name: "Criar projeto no GitHub" }).hasAttribute("disabled")).toBe(false);
      await pickOption(visibility, /^Público/);
    }
    await click(
      dialog.getByRole("button", { name: path === "create" ? "Criar projeto no GitHub" : "Salvar e conectar" }),
    );
    await settle(8);
    if (path === "create") {
      const retry = within(screen().getByRole("dialog")).getByRole("button", { name: /tentar/i });
      await click(retry);
      await settle(8);
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual(calls[1]);
      expect(calls[0]).toEqual([
        expect.any(String),
        { owner: "sample", title: "Pilot", installation: "10", visibility: "public", confirm: true },
      ]);
    } else {
      // One organization opens by itself: its boards are the first choice.
      await settle(6);
      await click(within(screen().getByRole("dialog")).getByText("Board #5"));
      await settle(6);
      expect(calls).toHaveLength(0);
    }
    expect((await api.issues.projects(ORG_ID)).projects).toHaveLength(1);
    const board = within(screen().getByRole("dialog"));
    expect(board.getByRole("radio", { name: /Issues abertas/ }).getAttribute("aria-checked")).toBe("true");
    await click(board.getByText("Contar issues"));
    expect(board.getByRole("button", { name: "Contar issues" }).hasAttribute("disabled")).toBe(true);
    await act(async () => first.resolve());
    await settle(5);
    expect(board.getByText(/Encontradas · 1009/)).toBeTruthy();
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(undefined);
    });
    await settle(4);
    // A focus change neither scans again nor takes the count away from the person reading it.
    expect(scans).toBe(1);
    expect(board.getByText(/Encontradas · 1009/)).toBeTruthy();
    // Nor does the organization's other GitHub activity, which refreshes every reader in the background.
    await act(async () => {
      applyIssueEvent(new QueryClient(), ORG_ID, { type: "github.invalidate" });
      // The broadcast reads once per burst, after its spread.
      await new Promise((done) => setTimeout(done, UNREAD_REFRESH_MS + UNREAD_SPREAD_MS + 50));
    });
    await settle(6);
    expect(scans).toBe(1);
    expect(board.getByText(/Encontradas · 1009/)).toBeTruthy();
    await click(board.getByText("Contar issues"));
    await settle(4);
    expect(board.getByText(/Muitas contagens seguidas/)).toBeTruthy();
    await click(board.getByText("Contar issues"));
    await settle(4);
    expect(board.getByText(/Encontradas · 1009/)).toBeTruthy();
    await click(board.getByText("sample/demo"));
    await click(board.getByText("sample/demo"));
    await settle(3);
    expect(scans).toBe(3);
    expect(board.queryByText(/Encontradas · 1009/)).toBeNull();
    await click(board.getByRole("radio", { name: /Personalizado/ }));
    await settle(3);
    expect(board.queryByText(/Encontradas · 1009/)).toBeNull();
    expect(board.getByLabelText("Sprints separados por vírgulas")).toBeTruthy();
    expect(within(screen().getByRole("dialog")).getByText("sample/demo")).toBeTruthy();
  });

const TEAM_REPOS = [
  { id: "R-api", name: "sample/api", private: true },
  { id: "R-app", name: "sample/app", private: true },
  { id: "R-site", name: "sample/site", private: false },
];
const sampleApp = async () => ({
  installable: true,
  installations: [
    {
      id: "app",
      installationId: 10,
      accountLogin: "sample",
      accountType: "Organization" as const,
      repositorySelection: "all" as const,
      suspended: false,
      createdAt: "2026-01-01",
    },
  ],
});

test("a private GitHub project is shared as tasks from the plan, once someone sees it and new tasks have a place", async () => {
  const { api, clinic, state } = await withProjects();
  api.githubApp.info = sampleApp as typeof api.githubApp.info;
  api.issues.manageProject = async () => ({ status: null });
  api.issues.discoverProjects = async () => ({ projects: [], repositories: [], fields: [] });
  api.issues.privateBoard = async () => ({ board: null, connection: null });
  api.issues.privateProject = async (_, __, input) =>
    input.number
      ? { projects: [], items: [], destinations: [{ id: "R-api", name: "sample/api" }] }
      : { projects: [{ id: "P", title: "Protected", number: 4 }], items: [] };
  const sent: Parameters<NonNullable<typeof api.issues.teamBoard>>[2][] = [];
  const status = {
    state: "active",
    number: 4,
    failures: 0,
    lastSuccess: null,
    syncing: false,
    repositories: TEAM_REPOS,
    defaultRepository: "R-api",
    audience: { roleIds: [], userIds: [] },
    tasks: 27,
  };
  api.issues.teamBoard = async (_, __, input) => {
    if (input.action !== "status") sent.push(input);
    if (input.action === "descriptions")
      return {
        descriptions: [{ number: 5, taskId: "t5", revision: "rev", local: "Local text", remote: "Github text" }],
      };
    if (input.action === "resolveDescription") return { descriptions: [] };
    if (input.action === "people") {
      const userId = Object.keys(input.people ?? {})[0] ?? null;
      return { accounts: [{ id: "U1", login: "walter-dev", name: "Walter", userId }] };
    }
    if (input.action === "plan")
      return {
        plan: {
          remoteProject: "P",
          title: "Protected",
          public: false,
          open: 27,
          repositories: TEAM_REPOS,
          statuses: [{ id: "s1", name: "Backlog", columnId: null, stage: "todo" }],
          priorities: [{ id: "p1", name: "Hight", priority: "high" }],
          sprint: null,
          accounts: [{ id: "U1", login: "walter-dev", name: "Walter", userId: null }],
        },
      };
    const connected = sent.find((s) => s.action === "connect");
    return { status: connected ? { ...status, audience: connected.audience } : null };
  };
  await go(api, `?project=${clinic.id}`);
  await key(screen().getByRole("button", { name: "Mais opções" }), "Enter");
  await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Editar projeto" }));
  await settle(4);
  const dialog = within(screen().getByRole("dialog", { name: "Editar projeto" }));
  const pick = async (label: string | RegExp, at = 0) => {
    await click(dialog.getAllByText(label)[at] as HTMLElement);
    await settle(5);
  };
  await pick("Conectar ao GitHub Projects");
  await pick("🔒 Protected #4");
  await pick(/^Compartilhar como tarefas/);
  // Nothing to press until the two choices nobody can make for the person are made.
  expect(dialog.queryByRole("button", { name: "Conectar e sincronizar nos dois sentidos" })).toBeNull();
  const person = state.members[0] as { userId: string; name: string };
  await pick(person.name);
  const places = dialog.getByRole("group", { name: "Para onde vão as tarefas novas por padrão" });
  expect(within(places).queryByText(/sample\/site/)).toBeNull();
  await click(within(places).getByText("sample/api"));
  await settle(5);
  await click(dialog.getByRole("button", { name: "Conectar e sincronizar nos dois sentidos" }));
  await settle(8);
  expect(sent.at(-1)).toMatchObject({
    action: "connect",
    number: 4,
    remoteProject: "P",
    audience: { roleIds: [], userIds: [person.userId] },
    repositories: ["R-api", "R-app", "R-site"],
    defaultRepository: "R-api",
    statuses: { s1: { stage: "todo" } },
    priorities: { p1: "high" },
    confirm: true,
  });
  expect(dialog.getByText(/Compartilhado do GitHub · #4/)).toBeTruthy();

  // Only the explicit confirmation writes the reviewer's edited combination.
  await pick("Revisar conflitos");
  expect(dialog.getByText(/Local text/)).toBeTruthy();
  expect(dialog.getByText(/Github text/)).toBeTruthy();
  await pick("Combinar e editar");
  const merged = dialog.getByRole("textbox", { name: "Combinar e editar" }) as HTMLTextAreaElement;
  expect(merged.value).toBe("Local text\n\nGithub text");
  await type(merged, "Reviewed");
  expect(sent.at(-1)).toEqual({ action: "descriptions" });
  await pick("Aplicar escolhas");
  expect(sent.at(-1)).toEqual({ action: "resolveDescription", taskId: "t5", revision: "rev", description: "Reviewed" });
  expect(dialog.queryByText(/Local text/)).toBeNull();

  // Whose account is whose can change once it runs, for who came to the team later.
  await pick("Ligar pessoas às contas do GitHub");
  const account = within(dialog.getByRole("group", { name: `Conta do GitHub · ${person.name}` }));
  expect(account.getByRole("radio", { name: "Sem conta" }).getAttribute("aria-checked")).toBe("true");
  await click(account.getByText("walter-dev (Walter)"));
  await settle(5);
  expect(sent.at(-1)).toEqual({ action: "people", people: { [person.userId]: "U1" } });
  expect(account.getByRole("radio", { name: "walter-dev (Walter)" }).getAttribute("aria-checked")).toBe("true");
});

test("a new task in a project shared from GitHub names its repository, and a public one waits for a yes", async () => {
  const { api, clinic } = await withProjects();
  api.issues.teamBoard = async () => ({
    status: {
      state: "active",
      number: 4,
      failures: 0,
      lastSuccess: null,
      syncing: false,
      repositories: TEAM_REPOS,
      defaultRepository: "R-api",
      audience: { roleIds: [], userIds: [] },
      tasks: 0,
    },
  });
  const create = api.issues.create;
  const made: Parameters<typeof create>[1][] = [];
  api.issues.create = async (orgId, input) => {
    made.push(input);
    return create(orgId, input);
  };
  await go(api, `?project=${clinic.id}`);
  await click(screen().getAllByRole("button", { name: /^Nova tarefa/ })[0] as HTMLElement);
  await settle(6);
  const form = within(screen().getByRole("dialog"));
  await type(form.getByLabelText("Título"), "Publicar o site");
  const submit = () => form.getByRole("button", { name: /^Criar/ }) as HTMLButtonElement;
  expect(form.queryByRole("button", { name: /^Quem vê/ })).toBeNull();
  expect(submit().disabled).toBe(false);
  await key(form.getByRole("button", { name: "Repositório: sample/api" }), "Enter");
  await click(screen().getByRole("menuitemcheckbox", { name: /sample\/site/ }));
  await settle(3);
  expect(submit().disabled).toBe(true);
  await click(form.getByRole("checkbox"));
  await settle(2);
  await click(submit());
  await settle(4);
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ projectId: clinic.id, githubRepository: { id: "R-site", confirmPublic: true } });
  expect(made[0]?.audience).toBeUndefined();
});
