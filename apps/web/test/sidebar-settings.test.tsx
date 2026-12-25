import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

type DesktopWindow = { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
const win = () => window as unknown as DesktopWindow;
const nav = () => document.getElementById("app-nav") as HTMLElement;
/** The open panel's gear, on top between Agora and the collapse (ADR 0310); collapsed, the strip's, under Agora. */
const gear = () => nav().querySelector<HTMLElement>(".sidebar__org .sidebar__head-settings");
const stripGear = () => nav().querySelector<HTMLElement>(".sidebar__col .sidebar__settings");

afterEach(async () => {
  const expand = document.querySelector<HTMLElement>('#app-nav[data-rail="true"] [data-sidebar-toggle]');
  if (expand) await act(async () => fireEvent.click(expand));
  cleanup();
  delete win().__agentesDesktop;
  delete win().__TAURI_INTERNALS__;
});

describe("Settings in a team's panel (ADR 0310, ADR 0265 §6)", () => {
  test("in a browser: a gear on top, between Agora and the collapse and drawn as they are; collapsed, a tile under Agora", async () => {
    const state = seedState();
    // Even where the server takes no feedback: nothing is left alone at the bottom of the list.
    state.authConfig = { ...state.authConfig, feedback: false };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const button = gear();
    expect(button?.tagName).toBe("A");
    expect(button?.getAttribute("aria-label")).toBe("Configurações");
    expect(button?.getAttribute("title")).toBe("Configurações");
    expect(button?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    expect(button?.previousElementSibling?.getAttribute("aria-label")).toBe("Agora");
    expect(button?.nextElementSibling?.getAttribute("aria-label")).toBe("Minimizar barra lateral");
    // The collapse's look: the kit's small ghost icon button.
    for (const c of ["ac-btn", "ac-btn--ghost", "ac-btn--sm", "ac-btn--icon"])
      expect(button?.classList.contains(c)).toBe(true);
    // Reached by Tab, as a link is.
    expect(button?.getAttribute("tabindex")).toBeNull();
    expect(nav().querySelector(".sidebar__feedback")).toBeNull();
    expect(nav().querySelectorAll('a[href$="/settings"]')).toHaveLength(1);
    await act(async () => fireEvent.click(within(nav()).getByRole("button", { name: "Minimizar barra lateral" })));
    await settle(3);
    expect(gear()).toBeNull();
    expect(stripGear()?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    expect(stripGear()?.previousElementSibling?.getAttribute("aria-label")).toBe("Agora");
  });

  const inTheApp = (local: boolean) => {
    const asked: Record<string, unknown>[] = [];
    win().__agentesDesktop = { version: "0.20.0", settings: 1 };
    win().__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
        if (cmd === "this_mac" && args?.request) asked.push(args.request);
        if (args?.request?.kind === "status") return { orgs: [], local };
        if (args?.request?.kind === "thisMacHealth") return { needs: 0, server: local };
        return {};
      },
    };
    return asked;
  };
  const openMenu = async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const tile = gear();
    expect(tile?.tagName).toBe("BUTTON");
    await act(async () => fireEvent.click(tile as HTMLElement));
    await settle(4);
    return screen().getByRole("dialog", { name: "Configurações" });
  };

  test("in the desktop app: a menu with the workspace's settings and this Mac's, which the app opens", async () => {
    const asked = inTheApp(false);
    const menu = await openMenu();
    const workspace = within(menu).getByRole("link", { name: /^Configurações de Acme/ });
    expect(workspace.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    expect(workspace.textContent).toContain("Pessoas, agentes, aplicativos e o plano.");
    const mac = within(menu).getByRole("button", { name: /^Este Mac/ });
    expect(mac.textContent).toContain("Pastas, ferramentas e o app.");
    await act(async () => fireEvent.click(mac));
    await settle(4);
    expect(asked).toContainEqual({ kind: "settings" });
    expect(screen().queryByRole("dialog", { name: "Configurações" })).toBeNull();
  });

  test("on the server the app runs on this Mac, the same row says This server", async () => {
    inTheApp(true);
    const menu = await openMenu();
    expect(within(menu).getByRole("button", { name: /^Este servidor/ })).toBeTruthy();
    expect(within(menu).queryByRole("button", { name: /^Este Mac/ })).toBeNull();
  });
});

describe("A personal workspace's search and settings (ADR 0159)", () => {
  const personal = () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    state.authConfig = { ...state.authConfig, feedback: true };
    return state;
  };
  const open = async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(personal()) });
    await settle(8);
  };

  test("a search field over the list, its first row the inbox, opens Go to", async () => {
    await open();
    const find = within(nav()).getByRole("button", { name: "Buscar" });
    expect(find.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    // Right over the list, whose first row is the inbox.
    expect(find.nextElementSibling?.classList.contains("sidebar__scroll")).toBe(true);
    const first = nav().querySelector(".sidebar__scroll a.sidebar__item");
    expect(first?.getAttribute("href")).toBe(`/org/${ORG_ID}/notifications`);
    let opened = 0;
    const count = () => opened++;
    window.addEventListener("agentes:palette", count);
    await act(async () => fireEvent.click(find));
    window.removeEventListener("agentes:palette", count);
    expect(opened).toBe(1);
  });

  test("Settings is a gear on top, between the bell and the collapse, named in its tip; nothing at the bottom", async () => {
    await open();
    const gear = nav().querySelector<HTMLElement>(".sidebar__org--person .sidebar__head-settings");
    expect(gear?.tagName).toBe("A");
    expect(gear?.getAttribute("aria-label")).toBe("Configurações");
    expect(gear?.getAttribute("title")).toBe("Configurações");
    expect(gear?.textContent).toBe("");
    expect(gear?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings`);
    expect(gear?.previousElementSibling?.getAttribute("aria-label")).toBe("Agora");
    expect(gear?.nextElementSibling?.getAttribute("aria-label")).toBe("Minimizar barra lateral");
    // Send feedback is in the person's menu, and with no calls here nothing stands at the bottom.
    expect(within(nav()).queryByText("Enviar feedback")).toBeNull();
    expect(nav().querySelector(".sidebar__gearline")).toBeNull();
    expect(within(nav()).queryByText("Configurações")).toBeNull();
  });

  test("in the desktop app the gear's menu has the settings, with the person's words, and this Mac's", async () => {
    const asked: Record<string, unknown>[] = [];
    win().__agentesDesktop = { version: "0.20.0", settings: 1 };
    win().__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
        if (cmd === "this_mac" && args?.request) asked.push(args.request);
        if (args?.request?.kind === "status") return { orgs: [], local: false };
        if (args?.request?.kind === "thisMacHealth") return { needs: 0, server: false };
        return {};
      },
    };
    await open();
    const gear = nav().querySelector<HTMLElement>(".sidebar__org--person .sidebar__head-settings");
    expect(gear?.tagName).toBe("BUTTON");
    await act(async () => fireEvent.click(gear as HTMLElement));
    await settle(4);
    const menu = screen().getByRole("dialog", { name: "Configurações" });
    const settings = within(menu).getByRole("link", { name: /^Configurações/ });
    expect(settings.textContent).toContain("Sua conta, agentes, aplicativos e o plano.");
    await act(async () => fireEvent.click(within(menu).getByRole("button", { name: /^Este Mac/ })));
    await settle(4);
    expect(asked).toContainEqual({ kind: "settings" });
  });
});
