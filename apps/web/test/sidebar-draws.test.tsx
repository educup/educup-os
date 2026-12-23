import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AgentStatus, type Channel, type DirectMessage, keys, type Person } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { countDraws } from "./renders";

/**
 * What the sidebar draws again when one thing changes: the row it changed, never the list around it. On a busy
 * workspace every row holds a menu, a face and a dozen of hooks, so the whole list costs more than the page beside it.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const ROWS = ["ChannelRow", "AgentRowBody", "PersonRowBody", "RightHandRow", "AlertChannelRow"];

/** #general on screen, everything settled, a DM with Ada and one with João. */
async function open() {
  const state = seedState();
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 30, unread: 1, body: "Pronto" });
  seedDm(state, { type: "person", id: "u-joao" }, { ago: 90, body: "Viu?" });
  const app = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(12);
  const draws = countDraws(app.container);
  const qc = app.services.queryClient;
  const drawn = () => Object.fromEntries(ROWS.flatMap((name) => (draws.of(name) ? [[name, draws.of(name)]] : [])));
  /** Changes a list as an event does, and says which rows drew. */
  const change = async <T,>(key: readonly unknown[], next: (list: T[]) => T[]) => {
    draws.forget();
    await act(async () => qc.setQueryData<T[]>(key, (list) => next(list ?? [])));
    await settle(2);
    return drawn();
  };
  return { ...app, state, draws, drawn, change };
}
const nav = () => document.getElementById("app-nav") as HTMLElement;

describe("the sidebar draws the row that changed", () => {
  test("a message in one channel, then reading it, draw that channel's row alone", async () => {
    const { change, draws } = await open();
    const set = (over: Partial<Channel>) =>
      change<Channel>(keys.channels(ORG_ID), (list) => list.map((c) => (c.id === ENG_ID ? { ...c, ...over } : c)));
    const row = () => nav().querySelector<HTMLElement>(`a[href$="/c/${ENG_ID}"]`);
    expect(await set({ unreadCount: 3, mentionCount: 1 })).toEqual({ ChannelRow: 1 });
    expect(row()?.dataset.unread).toBe("true");
    expect(await set({ unreadCount: 0, mentionCount: 0 })).toEqual({ ChannelRow: 1 });
    expect(row()?.dataset.unread).toBe("false");
    expect(draws.of("Sidebar")).toBe(0);
    // Nor the workspace's search, held around every page.
    expect(draws.of("HeaderSearchProvider")).toBe(0);
  });

  test("what stands around the rows, and the dialogs not opened yet, draw nothing for a message", async () => {
    const { change, draws } = await open();
    await change<Channel>(keys.channels(ORG_ID), (list) =>
      list.map((c) => (c.id === ENG_ID ? { ...c, unreadCount: 3 } : c)),
    );
    const still = [
      "NewChannelDialog",
      "SidebarSetupDialog",
      "ArchivedChannelsDialog",
      "RowMenusHost",
      "SidebarTools",
      "ToolList",
      "MoreTools",
      "SectionAdd",
      "DmShowMenu",
    ];
    expect(still.filter((name) => draws.of(name) > 0)).toEqual([]);
  });

  test("a message in one DM draws that row alone", async () => {
    const { change, draws } = await open();
    const set = (withId: string, over: Partial<DirectMessage>) =>
      change<DirectMessage>(keys.dms(ORG_ID), (list) =>
        list.map((d) => (d.with.id === withId ? { ...d, ...over } : d)),
      );
    expect(await set("u-joao", { unread: 2 })).toEqual({ PersonRowBody: 1 });
    expect(await set(ADA_ID, { unread: 0 })).toEqual({ AgentRowBody: 1 });
    // Newer, but its place is the one it had: only its row says so.
    const last = { id: "m-9", body: "Agora", createdAt: new Date(Date.now() + 1000).toISOString() };
    expect(await set(ADA_ID, { lastMessage: last as DirectMessage["lastMessage"] })).toEqual({ AgentRowBody: 1 });
    expect([draws.of("Sidebar"), draws.of("DmRows"), draws.of("HeaderSearchProvider")]).toEqual([0, 0, 0]);
  });

  test("a message that moves a DM to the top draws the list's order and that row, no other", async () => {
    const { change, draws } = await open();
    const order = () =>
      [...nav().querySelectorAll('[data-section="people"] a[href*="/dm/"]')].map((a) => a.getAttribute("href"));
    const joao = `/org/${ORG_ID}/dm/person/u-joao`;
    const at = order().indexOf(joao);
    expect(at).toBeGreaterThan(0);
    const last = { id: "m-9", body: "Cheguei", createdAt: new Date(Date.now() + 1000).toISOString() };
    const drawn = await change<DirectMessage>(keys.dms(ORG_ID), (list) =>
      list.map((d) => (d.with.id === "u-joao" ? { ...d, unread: 1, lastMessage: last as never } : d)),
    );
    expect(drawn).toEqual({ PersonRowBody: 1 });
    expect(order().indexOf(joao)).toBeLessThan(at);
    expect([draws.of("Sidebar"), draws.of("DmRows")]).toEqual([0, 1]);
  });

  test("a presence change draws the one whose presence it is", async () => {
    const { change } = await open();
    expect(
      await change<Person>(keys.people(ORG_ID), (list) =>
        list.map((p) => (p.userId === "u-joao" ? { ...p, presence: p.presence === "busy" ? "away" : "busy" } : p)),
      ),
    ).toEqual({ PersonRowBody: 1 });
    expect(
      await change<AgentStatus>(keys.agentStatus(ORG_ID), (list) =>
        list.map((s) => (s.agentId === ADA_ID ? { ...s, presence: s.presence === "out" ? "online" : "out" } : s)),
      ),
    ).toEqual({ AgentRowBody: 1 });
  });

  test("going to another conversation draws no row and not the sidebar: only the two links whose mark moved", async () => {
    const { router, draws, drawn } = await open();
    const go = async (channelId: string) => {
      await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
      await settle(10);
    };
    // Each visited once, so nothing is left to read or to mark read.
    await go(ENG_ID);
    await go(GENERAL_ID);
    draws.forget();
    await go(ENG_ID);
    expect(drawn()).toEqual({});
    expect(draws.of("Sidebar")).toBe(0);
    const current = [...nav().querySelectorAll("a[aria-current='page']")].map((a) => a.getAttribute("href"));
    expect(current).toEqual([`/org/${ORG_ID}/c/${ENG_ID}`]);
  });
});

test("a row's right click opens its menu the first time, though no row holds one until then", async () => {
  await open();
  const names = () =>
    within(screen().getByRole("menu"))
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
  const rightClick = async (el: Element | null) => {
    if (!el) throw new Error("no such row");
    await act(async () => fireEvent.contextMenu(el, { clientX: 20, clientY: 20 }));
    await settle(2);
  };
  const close = async () => {
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
  };
  await rightClick(nav().querySelector(`a[href$="/c/${ENG_ID}"]`));
  expect(names()).toContain("Copiar link");
  await close();
  await rightClick(nav().querySelector(`[data-agent-row="${ADA_ID}"] a`));
  expect(names()).toContain("Ver perfil");
  await close();
  await rightClick(nav().querySelector('a[href$="/dm/person/u-joao"]'));
  expect(names()).toContain("Copiar ID");
});
