import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Channel } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// "Hide private channels I'm not in" (ADR 0151 addendum of 2026-12-14): the administrator's view filter on the web.

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const SECRET_ID = "00000000-0000-4000-8000-0000000000d9";
const secret: Channel = {
  id: SECRET_ID,
  name: "secreto",
  topic: "",
  visibility: "private",
  isMember: false,
  seenAsAdmin: true,
  createdAt: new Date(0).toISOString(),
} as Channel;

const withSecret = (hide?: boolean) => {
  const state = seedState();
  state.channels.push(secret);
  if (hide !== undefined) withChatPrefs(state, { hideAdminChannels: hide });
  return state;
};
type State = ReturnType<typeof withSecret>;
const go = async (state: State, at = `/org/${ORG_ID}/c/${ENG_ID}`) => {
  await renderApp(at, { api: createFakeApi(state) });
  await settle(8);
  return state;
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
const nav = () => document.getElementById("app-nav") as HTMLElement;
/** A kit menu opens from its trigger with Enter, as a keyboard does. */
const openMenu = async (trigger: HTMLElement) => {
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.keyUp(trigger, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu");
};
const sent = (state: State) =>
  state.calls.filter((c) => c.method === "orgs.setChatPrefs").map((c) => c.args[1] as Record<string, unknown>);

describe("the sidebar", () => {
  test("Outros canais' menu hides them in one click; where the row was, the count and Mostrar", async () => {
    const state = await go(withSecret());
    const menu = await openMenu(within(nav()).getByRole("button", { name: /Outros canais/ }));
    expect(within(menu).getByRole("menuitem", { name: "secreto" })).toBeTruthy();
    await click(within(menu).getByRole("menuitem", { name: "Ocultar canais privados em que não estou" }));
    expect(sent(state)).toEqual([{ hideAdminChannels: true }]);
    expect(within(nav()).queryByRole("button", { name: /Outros canais/ })).toBeNull();
    const hint = within(nav()).getByRole("button", { name: /1 canal oculto/ });
    expect(hint.textContent).toContain("Mostrar");
    await click(hint);
    expect(sent(state)).toEqual([{ hideAdminChannels: true }, { hideAdminChannels: false }]);
    expect(within(nav()).getByRole("button", { name: /Outros canais/ })).toBeTruthy();
    expect(within(nav()).queryByRole("button", { name: /canal oculto/ })).toBeNull();
  });

  test("off, nothing changes: no hint, the row as before", async () => {
    await go(withSecret(false));
    expect(within(nav()).getByRole("button", { name: /Outros canais/ })).toBeTruthy();
    expect(within(nav()).queryByRole("button", { name: /oculto/ })).toBeNull();
  });
});

describe("the palette", () => {
  /** ⌘K opens it (and closes it): typed again, the open one searches. */
  const open = async (query: string) => {
    if (!screen().queryByRole("combobox", { name: "Ir para, ou pedir a um agente" })) {
      await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
      await settle(4);
    }
    const input = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    await act(async () => fireEvent.change(input, { target: { value: query } }));
    await settle(2);
    return within(screen().getByRole("listbox", { name: "Resultados" }))
      .queryAllByRole("option")
      .map((o) => o.textContent ?? "");
  };

  test("on, the hidden channel isn't found, and its command shows them again", async () => {
    const state = await go(withSecret(true));
    expect((await open("secreto")).some((o) => o.includes("#secreto"))).toBe(false);
    const found = await open("canais privados");
    expect(found.some((o) => o.includes("Mostrar canais privados em que não estou"))).toBe(true);
    const option = within(screen().getByRole("listbox", { name: "Resultados" }))
      .getAllByRole("option")
      .find((o) => o.textContent?.includes("Mostrar canais privados em que não estou"));
    if (!option) throw new Error("no command");
    await click(option);
    expect(sent(state)).toEqual([{ hideAdminChannels: false }]);
  });

  test("off, the channel is found and the command hides them", async () => {
    await go(withSecret());
    expect((await open("secreto")).some((o) => o.includes("#secreto"))).toBe(true);
    expect((await open("canais privados")).some((o) => o.includes("Ocultar canais privados em que não estou"))).toBe(
      true,
    );
  });
});

describe("a link to a hidden channel", () => {
  test("still opens it, says so, and offers Entrar and Voltar", async () => {
    await go(withSecret(true), `/org/${ORG_ID}/c/${SECRET_ID}`);
    expect(screen().getByText("Você está vendo um canal privado do qual não é membro")).toBeTruthy();
    expect(screen().getByRole("button", { name: "Voltar" })).toBeTruthy();
    expect(screen().getByRole("button", { name: /Entrar/ })).toBeTruthy();
  });

  test("with the filter off, the usual line and no Voltar", async () => {
    await go(withSecret(false), `/org/${ORG_ID}/c/${SECRET_ID}`);
    expect(screen().queryByText("Você está vendo um canal privado do qual não é membro")).toBeNull();
    expect(screen().queryByRole("button", { name: "Voltar" })).toBeNull();
  });
});
