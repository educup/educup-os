import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { focusManager, onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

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
test("private GitHub writes require a scoped review, never queue a retry and keep drafts across focus changes and discard them offline", async () => {
  const api = createFakeApi(seedState());
  const clinic = await api.issues.createProject(ORG_ID, { name: "Board", color: "teal" });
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
  const url = "https://github.com/fixture-org/hidden/issues/1";
  const row = { id: "one", title: "Secret issue", repository: "fixture-org/hidden", url, status: null, editable: true };
  const writes: Parameters<NonNullable<typeof api.issues.privateWrite>>[2][] = [];
  let denied = false;
  let fail = false;
  api.issues.privateProject = async (_, __, input) =>
    input.number
      ? { projects: [], items: [row], destinations: [{ id: "R", name: "fixture-org/empty" }] }
      : { projects: [{ id: "P", number: 8, title: "Protected" }], items: [] };
  api.issues.privateDetails = async (_, __, input) => {
    if (denied) throw Error("secret error");
    return {
      ...input,
      itemId: "PI",
      repositoryId: "repo",
      repository: row.repository,
      title: row.title,
      body: "Secret body",
      updatedAt: "now",
      editable: true,
      labels: [{ id: "l", name: "Hidden label" }],
      availableLabels: [{ id: "new", name: "Other label" }],
      assignees: [],
      assignableUsers: [{ id: "u", login: "guest" }],
      fields: [
        { id: "n", name: "Points", type: "NUMBER", options: [], value: 0 },
        { id: "d", name: "Date", type: "DATE", options: [], value: null },
        { id: "s", name: "State", type: "SINGLE_SELECT", options: [{ id: "blue", name: "Blue" }], value: "blue" },
      ],
      comments: [{ id: "c", author: "author", body: "Secret comment", createdAt: "2026-01-01", url }],
      hasOlderComments: true,
    };
  };
  api.issues.privateWrite = async (_, __, input) => {
    writes.push(input);
    if (fail) throw Error("secret error");
    return { updated: true };
  };
  const { services } = await renderApp(`/org/${ORG_ID}/issues?project=${clinic.id}`, { api });
  await settle(8);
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
  // The only organization opens by itself.
  await choose("Conectar ao GitHub Projects");
  await choose("🔒 Protected #8");
  const details = async () => choose("Detalhes da issue");
  // After a change the issue stays open, ready for the next one, its details read again in the background.
  const stillOpen = () => expect(edit.getByText("Descrição da issue")).toBeTruthy();
  const field = (name: string) => edit.getByRole("textbox", { name });
  async function confirm(expected: string) {
    const count = writes.length;
    await choose("Revisar alteração");
    expect(writes).toHaveLength(count);
    const project = edit.getByRole("link", { name: "fixture-org/projects/8" });
    expect(project.getAttribute("href")).toBe("https://github.com/orgs/fixture-org/projects/8");
    expect(project.closest("p")?.textContent).toContain(expected);
    await choose("Atualizar no GitHub");
    expect(writes).toHaveLength(count + 1);
  }
  await details();
  expect(edit.getByText("Secret body")).toBeTruthy();
  expect(edit.getByText(/Secret comment/)).toBeTruthy();
  expect(edit.getByText("@author")).toBeTruthy();
  await choose("Descrição da issue");
  await type(field("Descrição da issue"), "New body");
  await confirm("New body");
  stillOpen();
  await choose("Etiquetas da issue");
  await choose("Other label");
  await confirm("Other label");
  stillOpen();
  await choose("Responsáveis");
  await choose("@guest");
  await confirm("@guest");
  stillOpen();
  await choose("Points");
  await type(field("Points"), "3.5");
  await confirm("3.5");
  stillOpen();
  await choose("State");
  await choose("Blue");
  await confirm("Sem valor");
  stillOpen();
  await choose("Date");
  await type(field("Date (YYYY-MM-DD)"), "2026-02-29");
  expect(edit.getByRole("button", { name: "Revisar alteração" }).hasAttribute("disabled")).toBe(true);
  await type(field("Date (YYYY-MM-DD)"), "2026-02-28");
  await confirm("2026-02-28");
  stillOpen();
  await choose("Fechar");
  await choose("Criar issue privada");
  await type(field("Novo título"), " New private issue ");
  await type(field("Descrição da issue"), "New private body");
  await choose("fixture-org/empty");
  await confirm("fixture-org/empty");
  await details();
  await choose("Comentar no GitHub");
  await type(field("Comentar no GitHub"), "discard me");
  await choose("Revisar alteração");
  try {
    await act(async () => {
      focusManager.setFocused(false);
    });
    expect(edit.queryByText(/discard me/)).toBeTruthy();
    await act(async () => {
      onlineManager.setOnline(false);
    });
    expect(edit.queryByText(/discard me/)).toBeNull();
    expect(edit.queryByText(/Secret issue/)).toBeNull();
  } finally {
    await act(async () => {
      onlineManager.setOnline(true);
      focusManager.setFocused(undefined);
    });
  }
  await settle(5);
  expect(edit.queryByText("Atualizar no GitHub")).toBeNull();
  await details();
  await choose("Comentar no GitHub");
  await type(field("Comentar no GitHub"), "  New comment ");
  fail = true;
  denied = true;
  await confirm("New comment");
  expect(edit.getByText(/Não foi possível confirmar a mudança/)).toBeTruthy();
  // Still on the issue: its details read again, now refused, show nothing private.
  expect(edit.queryByText("Secret body")).toBeNull();
  expect(edit.queryByText(/secret error/)).toBeNull();
  expect(edit.getByText(/Não foi possível carregar todos os detalhes/)).toBeTruthy();
  expect(writes.map((w) => w.change)).toEqual([
    { kind: "body", before: "Secret body", value: "New body" },
    { kind: "labels", before: ["l"], value: ["l", "new"] },
    { kind: "assignees", before: [], value: ["u"] },
    { kind: "field", fieldId: "n", before: 0, value: 3.5 },
    { kind: "field", fieldId: "s", before: "blue", value: null },
    { kind: "field", fieldId: "d", before: null, value: "2026-02-28" },
    {
      kind: "create",
      repositoryId: "R",
      repository: "fixture-org/empty",
      title: "New private issue",
      body: "New private body",
    },
    { kind: "comment", value: "New comment" },
  ]);
  expect(new Set(writes.map((w) => w.operationId)).size).toBe(8);
  for (const w of writes) expect(w).toMatchObject({ installation: "10", number: 8, remoteProject: "P", confirm: true });
  const cache = services.queryClient;
  expect(
    JSON.stringify([
      cache
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
      cache
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    ]),
  ).not.toMatch(/Secret body|New private body|New comment|discard me/);
}, 20000);

test("moving a private card stages the live GitHub status and requires confirmation", async () => {
  const api = createFakeApi(seedState());
  const p = await api.issues.createProject(ORG_ID, { name: "Private board", color: "teal" });
  const statuses = [
    { id: "todo", name: "Waiting", column: null },
    { id: "done", name: "Finished", column: null },
  ];
  const item = {
    id: "I",
    title: "Private card",
    url: "https://github.com/example/sample/issues/1",
    repository: "example/sample",
    status: "Waiting",
  };
  const editor = {
    installation: "1",
    number: 1,
    remoteProject: "P",
    destinations: [{ id: "R", name: item.repository }],
  };
  api.issues.privateBoard = async () => ({
    board: { mode: "two-way", agents: "inherit", audience: "github", items: [item], statuses, editor },
  });
  api.issues.privateDetails = async (_, __, input) => ({
    ...input,
    itemId: "PI",
    repositoryId: "R",
    repository: item.repository,
    title: item.title,
    body: "",
    updatedAt: "now",
    editable: true,
    labels: [],
    availableLabels: [],
    assignees: [],
    assignableUsers: [],
    fields: [{ id: "S", name: "Status", type: "SINGLE_SELECT", value: "todo", options: statuses }],
    comments: [],
    hasOlderComments: false,
  });
  const writes: unknown[] = [];
  api.issues.privateWrite = async (_, __, input) => {
    writes.push(input.change);
    return { updated: true };
  };
  await renderApp(`/org/${ORG_ID}/issues?project=${p.id}`, { api });
  await settle(8);
  const card = screen().getByText(item.title).closest("article");
  const target = screen().getByText("Finished").closest("fieldset");
  if (!card || !target) throw Error("Missing private board");
  await act(async () => {
    fireEvent.dragStart(card, { dataTransfer: { setData() {} } });
    fireEvent.drop(target);
  });
  await settle(6);
  expect(writes).toHaveLength(0);
  expect(screen().getByRole("link", { name: "example/sample#1" }).getAttribute("href")).toBe(item.url);
  await click(screen().getByText("Atualizar no GitHub"));
  await settle(4);
  expect(writes).toEqual([{ kind: "field", fieldId: "S", before: "todo", value: "done" }]);
});
