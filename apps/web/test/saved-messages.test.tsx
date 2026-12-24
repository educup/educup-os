import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { barsFromTheStart, renderApp, screen, settle } from "./render";

barsFromTheStart();
afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const openMenu = async (trigger: HTMLElement) => {
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
  return screen().getByRole("menu");
};
const messageMenu = () =>
  openMenu(
    within(screen().getByRole("toolbar", { name: "Ações da mensagem de João" })).getByRole("button", {
      name: "Mais ações da mensagem",
    }),
  );
const item = (menu: HTMLElement, name: string) => within(menu).getByRole("menuitem", { name });
const keeps = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "savedMessages.keep").map((c) => c.args.slice(1));
const inChannel = async (state = seedState()) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return state;
};
const inSaved = async (state: ReturnType<typeof seedState>) => {
  const app = await renderApp(`/org/${ORG_ID}/notifications?filter=saved`, { api: createFakeApi(state) });
  await settle(8);
  return app;
};
const tomorrow = () => new Date(Date.now() + 26 * 3600_000).toISOString();

describe("a message's menu", () => {
  test("someone else's message is saved, said with Undo, and its menu then lets it go", async () => {
    const state = await inChannel();
    await click(item(await messageMenu(), "Salvar"));
    await settle(4);
    expect(keeps(state)).toEqual([["m-1", { saved: true }]]);
    const undo = screen().getByRole("button", { name: "Desfazer" });
    expect(item(await messageMenu(), "Remover dos salvos")).toBeTruthy();
    await click(undo);
    await settle(4);
    expect(state.kept).toEqual([]);
  });

  test("a reminder is one of my own times, and is taken back from the same place", async () => {
    const state = await inChannel();
    await click(item(await messageMenu(), "Lembrar"));
    const dialog = await screen().findByRole("dialog", { name: "Lembrar desta mensagem" });
    const before = Date.now();
    await click(within(dialog).getByRole("button", { name: "Em 1 hora" }));
    await settle(4);
    expect(screen().queryByRole("dialog")).toBeNull();
    const at = Date.parse(state.kept?.[0]?.remindAt ?? "");
    expect(Math.abs(at - before - 3600_000)).toBeLessThan(70_000);
    expect(state.kept?.[0]?.saved).toBe(false);

    await click(item(await messageMenu(), "Mudar o lembrete"));
    await click(within(await screen().findByRole("dialog")).getByRole("button", { name: "Remover o lembrete" }));
    await settle(4);
    expect(state.kept).toEqual([]);
  });
});

describe("Saved in the inbox", () => {
  test("lists what I keep, with its reminder, and a row opens the message where it was said", async () => {
    const state = seedState();
    state.kept = [
      { messageId: "m-1", saved: true, remindAt: null },
      { messageId: "m-2", saved: false, remindAt: tomorrow() },
    ];
    const { router } = await inSaved(state);
    const rows = within(screen().getByRole("list", { name: "Salvas" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("João");
    expect(rows[0]?.querySelector(".ib-saved__when")).toBeNull();
    expect(rows[1]?.querySelector(".ib-saved__when")).toBeTruthy();
    await click(within(rows[0] as HTMLElement).getByRole("link"));
    await settle(6);
    expect(router.state.location.href).toBe(`/org/${ORG_ID}/c/${ENG_ID}?m=m-1`);
  });

  test("a row let go of leaves the list, and an empty list says how to fill it", async () => {
    const state = seedState();
    state.kept = [{ messageId: "m-1", saved: true, remindAt: null }];
    await inSaved(state);
    const row = within(screen().getByRole("list", { name: "Salvas" })).getByRole("listitem");
    await click(item(await openMenu(within(row).getByRole("button")), "Remover dos salvos"));
    await settle(4);
    expect(state.kept).toEqual([]);
    expect(screen().getByText("Nada salvo ainda")).toBeTruthy();
  });

  test("the inbox's filter by source narrows it, without the one that is only for notices", async () => {
    const state = seedState();
    state.kept = [
      { messageId: "m-1", saved: true, remindAt: null },
      { messageId: "m-2", saved: true, remindAt: null },
    ];
    const { router } = await renderApp(`/org/${ORG_ID}/notifications?filter=saved&scope=user%3Au-joao`, {
      api: createFakeApi(state),
    });
    await settle(8);
    const rows = () => within(screen().getByRole("list", { name: "Salvas" })).queryAllByRole("listitem");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain("João");
    // The same button as on the other tabs, saying what it is on.
    expect(screen().getByRole("button", { name: "Limpar filtros" })).toBeTruthy();
    // Nothing of a source with none of them: said so, with the way back to all.
    await act(async () => router.navigate({ to: ".", search: { filter: "saved", scope: "threads" } as never }));
    await settle(6);
    expect(rows()).toHaveLength(0);
    expect(screen().queryByText("Nada salvo ainda")).toBeNull();
    await click(screen().getAllByRole("button", { name: "Limpar filtros" }).at(-1) as HTMLElement);
    await settle(6);
    expect(rows()).toHaveLength(2);
    // "Tracked" follows notices: on another tab it filters, here it is no filter.
    await act(async () => router.navigate({ to: ".", search: { filter: "saved", scope: "tracked" } as never }));
    await settle(6);
    expect(rows()).toHaveLength(2);
  });

  test("the tab is beside the others", async () => {
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(seedState()) });
    await settle(8);
    await click(screen().getByRole("button", { name: "Salvas" }));
    await settle(4);
    expect(screen().getByRole("button", { name: "Salvas" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen().getByText("Nada salvo ainda")).toBeTruthy();
  });
});

test("the reminder's notice says whose message it is and can be answered from the inbox", async () => {
  const state = seedState();
  state.notifications = [
    notification({
      id: "n-remind",
      kind: "message_reminder",
      actors: [{ type: "user", id: "u-joao" }],
      source: { channelId: ENG_ID, messageId: "m-1" },
      latest: { text: "o login está devolvendo 401" },
    }),
  ];
  await renderApp(`/org/${ORG_ID}/notifications?filter=all`, { api: createFakeApi(state) });
  await settle(8);
  expect(document.querySelector('[data-n="n-remind"]')?.textContent).toContain("Lembrete: uma mensagem de João");
  expect(document.querySelector(".ib-read")?.textContent).toContain("Responder");
});
