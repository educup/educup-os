import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, meWithRole, NOW, ORG_ID, seedState } from "./fake-api";
import { barsFromTheStart, renderApp, screen, settle } from "./render";

barsFromTheStart();

afterEach(() => cleanup());
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const button = (name: string) => screen().getByRole("button", { name });
async function open(api: ReturnType<typeof createFakeApi>, settings = false) {
  await renderApp(`/org/${ORG_ID}/${settings ? "settings/general" : `c/${ENG_ID}`}`, { api });
  await settle(8);
}
test("report from a message requires a reason and sends its id, not its text", async () => {
  const api = createFakeApi();
  const calls: unknown[] = [];
  api.moderation.report = async (...args) => {
    calls.push(args);
  };
  await open(api);
  const row = screen().getByRole("toolbar", { name: "Ações da mensagem de João" });
  const more = within(row).getByRole("button", { name: "Mais ações da mensagem" });
  await act(async () => {
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.keyUp(more, { key: "Enter" });
  });
  await settle(3);
  await click(screen().getByRole("menuitem", { name: "Denunciar mensagem" }));
  expect(button("Enviar denúncia").hasAttribute("disabled")).toBe(true);
  await act(async () =>
    fireEvent.change(screen().getByRole("textbox", { name: "O que aconteceu?" }), { target: { value: "  spam " } }),
  );
  await click(button("Enviar denúncia"));
  expect(calls).toEqual([[ORG_ID, { messageId: "m-1", reason: "spam" }]]);
});
async function openPersonMenu() {
  await click(screen().getAllByRole("button", { name: "Perfil de João" })[0] as HTMLElement);
  const more = within(screen().getByRole("dialog", { name: "Perfil" })).getByRole("button", { name: "Mais" });
  await act(async () => fireEvent.pointerDown(more, { button: 0, ctrlKey: false }));
  await settle(3);
}
test("a failed report keeps the reason for retry and sends only the person's id", async () => {
  const api = createFakeApi();
  const calls: unknown[] = [];
  api.moderation.report = async (...args) => {
    calls.push(args);
    if (calls.length === 1) throw new Error("offline");
  };
  await open(api);
  await openPersonMenu();
  await click(screen().getByRole("menuitem", { name: "Denunciar pessoa" }));
  const reason = () => screen().getByRole("textbox", { name: "O que aconteceu?" }) as HTMLTextAreaElement;
  await act(async () => fireEvent.change(reason(), { target: { value: "spam" } }));
  await click(button("Enviar denúncia"));
  expect(reason().value).toBe("spam");
  await click(button("Enviar denúncia"));
  expect(calls).toEqual(Array(2).fill([ORG_ID, { userId: "u-joao", reason: "spam" }]));
  expect(screen().queryByRole("dialog", { name: "Denunciar pessoa" })).toBeNull();
});
test("profile menu toggles direct message blocking", async () => {
  const api = createFakeApi();
  const calls: unknown[] = [];
  let blocked: string[] = [];
  api.moderation.blocks = async () => blocked;
  api.moderation.block = async (org, id, value) => {
    calls.push([org, id, value]);
    blocked = value ? [id] : [];
  };
  await open(api);
  for (const label of ["Bloquear", "Desbloquear"]) {
    await openPersonMenu();
    expect(screen().getByRole("menuitem", { name: "Denunciar pessoa" })).toBeTruthy();
    await click(screen().getByRole("menuitem", { name: label }));
    await click(button(label));
  }
  expect(calls).toEqual([
    [ORG_ID, "u-joao", true],
    [ORG_ID, "u-joao", false],
  ]);
});
test("workspace admins confirm a suspension and restore access from the refreshed queue", async () => {
  const api = createFakeApi();
  const calls: unknown[] = [];
  const member = { userId: "u-joao", name: "João" };
  const report = {
    id: "r-1",
    canDelete: false,
    canSuspend: true,
    createdAt: NOW.toISOString(),
    reporterName: "Anna",
    targetName: member.name,
    userId: member.userId,
    messageId: null,
    body: null,
    reason: "spam",
  };
  api.moderation.queue = async () => ({
    reports: calls.length ? [] : [report],
    suspended: calls.length === 1 ? [member] : [],
  });
  api.moderation.resolve = async (...args) => {
    calls.push(args);
  };
  api.moderation.restore = async (...args) => {
    calls.push(args);
  };
  await open(api, true);
  await click(button("Denúncias"));
  expect(screen().getByText("spam")).toBeTruthy();
  for (const label of ["Suspender membro", "Restaurar acesso"]) {
    await click(button(label));
    await click(within(screen().getByRole("dialog", { name: label })).getByRole("button", { name: label }));
  }
  expect(calls).toEqual([
    [ORG_ID, "r-1", "suspend"],
    [ORG_ID, member.userId],
  ]);
  expect(screen().getByText("Nada para revisar")).toBeTruthy();
});
test("ordinary members cannot open or preload the admin queue", async () => {
  const state = seedState();
  meWithRole(state, []);
  const api = createFakeApi(state);
  let loaded = false;
  api.moderation.queue = async () => {
    loaded = true;
    return { reports: [], suspended: [] };
  };
  await open(api, true);
  expect(screen().queryByRole("button", { name: "Denúncias" })).toBeNull();
  expect(loaded).toBe(false);
});

test("inaccessible reports expose neither destructive action, and dismissing them refreshes the list", async () => {
  const api = createFakeApi();
  const calls: unknown[] = [];
  api.moderation.queue = async () => ({
    reports: calls.length
      ? []
      : [
          {
            id: "r-2",
            createdAt: NOW.toISOString(),
            userId: "other",
            messageId: null,
            body: null,
            reason: "review",
            targetName: "Alex",
            reporterName: "Bo",
            canSuspend: false,
            canDelete: false,
          },
        ],
    suspended: [],
  });
  api.moderation.resolve = async (...args) => {
    calls.push(args);
  };
  await open(api, true);
  await click(button("Denúncias"));
  expect(screen().queryByRole("button", { name: "Suspender membro" })).toBeNull();
  expect(screen().queryByRole("button", { name: "Excluir mensagem" })).toBeNull();
  await click(button("Dispensar denúncia"));
  expect(calls).toEqual([[ORG_ID, "r-2", "dismiss"]]);
  expect(screen().getByText("Nada para revisar")).toBeTruthy();
});
