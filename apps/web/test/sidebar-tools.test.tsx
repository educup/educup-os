import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError } from "@agenteschat/client";
import { icons, installTitleTips, TITLE_TIP_ID, TITLE_TIP_OPEN_MS } from "@agenteschat/ui";
import { act, cleanup, createEvent, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(async () => {
  // The collapse is kept beside the sidebar (sidebar-state.ts), past a test: a test that collapsed it expands it back.
  const expand = document.querySelector<HTMLElement>('#app-nav[data-rail="true"] [data-sidebar-toggle]');
  if (expand) await act(async () => fireEvent.click(expand));
  cleanup();
  localStorage.clear();
});

type State = ReturnType<typeof seedState>;
const go = async (state: State = seedState()) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return state;
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
// The page behind an open dialog is hidden from roles: the sidebar by its element.
const nav = () => document.getElementById("app-nav") as HTMLElement;
/** The tools on top of the panel (ADR 0310), as rows with their names: Início first and the app store last by default. */
const toolLinks = () => [
  ...nav().querySelectorAll<HTMLElement>('.sidebar__block[data-section="tools"] .sidebar__tools > a.sidebar__item'),
];
const rows = () => toolLinks().map((l) => l.querySelector(".sidebar__item-label")?.textContent);
/** Início and the app store: tools like the rest, in sight first and last by default (their own tests place them). */
const ENDS = ["Início", "Loja de apps"];
/** The tools in sight, in order (More keeps the rest), between Início and the app store. */
const listed = () => rows().filter((r) => !ENDS.includes(r ?? ""));
/** The rail's column (ADR 0310: the icon strip a collapsed panel leaves). */
const column = () => within(nav()).getByRole("toolbar", { name: "Ferramentas" });
const tiles = () =>
  [...nav().querySelectorAll(".sidebar__col > a.sidebar__tile:not(.sidebar__settings)")].map(
    (l) => l.getAttribute("aria-label")?.split(",")[0],
  );
const collapse = () => click(within(nav()).getByRole("button", { name: "Minimizar barra lateral" }));
const openMore = async () => {
  await click(within(nav()).getByRole("button", { name: "Mais" }));
  return screen().getByRole("dialog", { name: "Mais" });
};
/** What More lists, each tool's name before its line on what it is for. */
const inMore = (more: HTMLElement) =>
  within(more)
    .getAllByRole("link")
    .map((l) => l.querySelector(".ac-menu__label")?.firstChild?.textContent);
const openSetup = async () => {
  await click(within(await openMore()).getByRole("button", { name: "Personalizar a barra lateral" }));
  return screen().getByRole("dialog", { name: "Personalizar a barra lateral" });
};
const choose = (dialog: HTMLElement, tool: string, place: string) =>
  click(within(within(dialog).getByRole("radiogroup", { name: tool })).getByRole("radio", { name: place }));
const chosen = (dialog: HTMLElement, tool: string) =>
  within(within(dialog).getByRole("radiogroup", { name: tool }))
    .getAllByRole("radio")
    .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
/** What each choice sent: the tool and its place (null: back on its default), or `{}` for Restaurar o padrão. */
const sent = (state: State) =>
  state.calls
    .filter((c) => c.method === "orgs.setSidebarItem" || c.method === "orgs.setSidebarItems")
    .map((c) => c.args.slice(1));
const noneWaiting = (over: Parameters<typeof seedState>[0] = {}) => {
  const state = seedState(over);
  for (const a of state.approvals) a.status = "approved";
  for (const p of state.proposals) p.status = "accepted";
  return state;
};

describe("the tools on top", () => {
  test("an existing custom order gets Support and Apps next to Inbox, each with its own place", async () => {
    const state = seedState({
      authConfig: { workspaceApps: true },
      sidebarToolOrder: ["drive", "waiting", "issues", "agents"],
    });
    const api = createFakeApi(state);
    const original = api.orgs.overview;
    api.orgs.overview = async (...args) => ({ ...(await original(...args)), support: true });
    const rendered = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const links = () => toolLinks().map((el) => el.getAttribute("href")?.split("/").pop());
    const start = links().indexOf("notifications");
    expect(start).toBeGreaterThan(links().indexOf("drive"));
    expect(links().slice(start, start + 3)).toEqual(["notifications", "support", "apps"]);
    expect(nav().querySelectorAll('a[href$="/apps"]')).toHaveLength(1);
    const support = toolLinks()[start + 1];
    if (!support) throw new Error("Expected Support beside Inbox");
    await act(async () => {
      fireEvent.keyDown(support, { altKey: true, shiftKey: true, key: "ArrowDown" });
    });
    await settle(5);
    expect(links().slice(start, start + 3)).toEqual(["notifications", "apps", "support"]);
    expect(state.sidebarToolOrder?.indexOf("support")).toBe((state.sidebarToolOrder?.indexOf("apps") ?? 0) + 1);
    state.sidebarItems = { apps: "more" };
    await act(async () => {
      await rendered.services.queryClient.invalidateQueries();
    });
    await settle(5);
    expect(links()).toContain("support");
    expect(links()).not.toContain("apps");
  });
  test("unavailable workspace tools stay out of the tool list even after a saved choice", async () => {
    await go(seedState({ authConfig: { workspaceApps: false }, sidebarItems: { apps: "always", support: "always" } }));
    expect(toolLinks().some((a) => /\/(apps|support)$/.test(a.getAttribute("href") ?? ""))).toBe(false);
  });

  test("the tools are rows of the panel, icon and name, the first block: each drags (its grip opens nothing), Início first", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const before = router.state.location.pathname;
    // One panel (ADR 0310): no column beside it while it is open.
    expect(nav().querySelector(".sidebar__col")).toBeNull();
    expect(nav().querySelector(".sidebar__scroll > .sidebar__block")?.getAttribute("data-section")).toBe("tools");
    const tasks = toolLinks().find((l) => l.textContent?.startsWith("Tarefas")) as HTMLElement;
    expect(tasks.querySelector(".sidebar__item-label")?.textContent).toBe("Tarefas");
    expect(tasks.getAttribute("draggable")).toBe("true");
    const grip = tasks.querySelector(".sidebar__tool-grip") as HTMLElement;
    await click(grip);
    expect(router.state.location.pathname).toBe(before);
    // Início is a tool like the rest (first by default): it drags too.
    expect(rows()[0]).toBe("Início");
    expect(toolLinks()[0]?.getAttribute("draggable")).toBe("true");
    // Ir para is over the list, and Agora and the collapse beside the workspace.
    expect(
      within(nav())
        .getByRole("button", { name: /Buscar/ })
        .getAttribute("aria-keyshortcuts"),
    ).toContain("Control+K");
    expect(nav().querySelector(".sidebar__org .sidebar__head-collapse")).not.toBeNull();
    expect(nav().querySelector(".sidebar__org .sidebar__agora")).not.toBeNull();
  });

  test("collapsed, the panel leaves its icon strip: tiles named by their label, tips on their right, the faces under them", async () => {
    await go();
    await collapse();
    expect(nav().getAttribute("data-rail")).toBe("true");
    expect(column().getAttribute("data-tip-side")).toBe("right");
    expect(column().getAttribute("aria-orientation")).toBe("vertical");
    const tile = within(column()).getByRole("link", { name: /^Tarefas/ });
    expect(tile.querySelector(".sidebar__item-label")).toBeNull();
    expect(within(column()).getByRole("button", { name: "Ir para" }).getAttribute("aria-keyshortcuts")).toContain(
      "Control+K",
    );
    expect(tiles().slice(0, 4)).toEqual(["Início", "Caixa de entrada", "Agentes", "Tarefas"]);
    // The conversations stay as faces and initials, their marks on them; Mais, Agora and the expand at its foot.
    expect(column().querySelector(".sidebar__col-list")).not.toBeNull();
    expect(within(column()).getByRole("button", { name: "Mais" })).toBeTruthy();
    expect(within(column()).getByRole("button", { name: "Expandir barra lateral" })).toBeTruthy();
    await click(within(nav()).getByRole("button", { name: "Expandir barra lateral" }));
    expect(nav().querySelector(".sidebar__col")).toBeNull();
  });

  test("Inbox is the single destination even with unread and waiting threads", async () => {
    await go({ ...seedState(), unreadThreads: 7, waitingThreads: 2 });
    expect(listed()).not.toContain("Threads");
    expect(listed()).toContain("Caixa de entrada");
    await collapse();
    expect(within(column()).queryByRole("link", { name: /^Threads/ })).toBeNull();
    expect(within(column()).getByRole("link", { name: /^Caixa de entrada/ })).toBeTruthy();
  });

  test("every entry of the column shows the kit's tip on hover, a tile with a count on it too", async () => {
    const state = seedState({ unreadThreads: 3, waitingThreads: 2 });
    state.unreadTasks = [{ issueId: "issue-1", unread: 1, mentions: 1 }];
    await go(state);
    await collapse();
    const column = within(nav()).getByRole("toolbar", { name: "Ferramentas" });
    const entries = [...column.querySelectorAll<HTMLElement>(":scope > a, :scope > button, .sidebar__tile")];
    expect(entries.some((e) => e.querySelector(".ac-count"))).toBe(true);
    const off = installTitleTips();
    try {
      for (const entry of entries) {
        await act(async () => fireEvent.pointerOver(entry, { pointerType: "mouse" }));
        await act(() => new Promise((r) => setTimeout(r, TITLE_TIP_OPEN_MS + 20)));
        const tip = document.getElementById(TITLE_TIP_ID)?.textContent;
        expect({ entry: entry.getAttribute("aria-label") ?? entry.className, tip: Boolean(tip?.trim()) }).toEqual({
          entry: entry.getAttribute("aria-label") ?? entry.className,
          tip: true,
        });
        await act(async () => fireEvent.pointerOut(entry, { pointerType: "mouse", relatedTarget: null }));
      }
    } finally {
      off();
    }
  });

  test("↑ and ↓ move between the strip's tiles, Home and End to its ends", async () => {
    await go();
    await collapse();
    const search = within(column()).getByRole("button", { name: "Ir para" });
    search.focus();
    await act(async () => fireEvent.keyDown(search, { key: "ArrowDown" }));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Início");
    await act(async () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" }));
    expect(document.activeElement?.getAttribute("data-sidebar-toggle")).toBe("");
  });

  test("by default the inbox, Agentes, Tarefas, Drive and Equipe; the rest in More, then Personalizar", async () => {
    await go();
    expect(rows()[0]).toBe("Início");
    expect(rows()).not.toContain("Painéis");
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
    const more = await openMore();
    expect(inMore(more)).toEqual(["Wiki", "Rotinas", "Calendário", "Skills", "Painéis", "Gerenciador de tarefas"]);
    expect(
      within(more)
        .getByRole("link", { name: /Painéis/ })
        .getAttribute("href"),
    ).toBe(`/org/${ORG_ID}/dashboards`);
    expect(
      within(more)
        .getByRole("link", { name: /Gerenciador de tarefas/ })
        .getAttribute("href"),
    ).toBe(`/org/${ORG_ID}/task-manager`);
    expect(within(more).getByRole("button", { name: "Personalizar a barra lateral" })).toBeTruthy();
    cleanup();
    // With nothing waiting Inbox stays in sight (its place is "always").
    await go(noneWaiting());
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
  });

  test("Personalizar: each choice moves the tool at once and is saved for me; Restaurar o padrão undoes them", async () => {
    const state = await go(noneWaiting());
    const dialog = await openSetup();
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
    // The inbox is one of the tools (ADR 0310), in sight by default, with threads inside it.
    expect(chosen(dialog, "Caixa de entrada")).toBe("Sempre");
    expect(within(dialog).queryByText("Threads")).toBeNull();
    const offered = (tool: string) =>
      within(within(dialog).getByRole("radiogroup", { name: tool }))
        .getAllByRole("radio")
        .map((r) => r.textContent);
    // Approvals is no longer a tool (ADR 0218): the inbox lists them.
    expect(within(dialog).queryByRole("radiogroup", { name: "Aprovações" })).toBeNull();
    expect(offered("Wiki")).toEqual(["Sempre", "Em Mais"]);
    // Routines is a tool of its own beside the calendar (DIVERGENCE.md).
    expect(offered("Rotinas")).toEqual(["Sempre", "Em Mais"]);
    const reset = within(dialog).getByRole("button", { name: "Restaurar o padrão" }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);

    await choose(dialog, "Wiki", "Sempre");
    expect(listed()).toEqual([
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Wiki",
      "Drive",
      "Equipe",
    ]);
    await choose(dialog, "Drive", "Em Mais");
    await choose(dialog, "Rotinas", "Sempre");
    expect(listed()).toEqual([
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Wiki",
      "Rotinas",
      "Equipe",
    ]);
    // One tool each time: what another device chose meanwhile stays.
    expect(sent(state)).toEqual([
      ["wiki", "always"],
      ["drive", "more"],
      ["routines", "always"],
    ]);
    expect(state.sidebarItems).toEqual({ wiki: "always", drive: "more", routines: "always" });
    // Back on its default: the tool leaves the saved choices.
    await choose(dialog, "Drive", "Sempre");
    expect(sent(state).at(-1)).toEqual(["drive", null]);
    expect(state.sidebarItems).toEqual({ wiki: "always", routines: "always" });

    expect(reset.disabled).toBe(false);
    await click(reset);
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
    expect(sent(state).at(-1)).toEqual([{}]);
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
  });

  test("another device moved a tool after this one loaded: Personalizar shows it, and a choice here keeps it", async () => {
    const state = await go(noneWaiting());
    state.sidebarItems = { wiki: "always" };
    const dialog = await openSetup();
    expect(chosen(dialog, "Wiki")).toBe("Sempre");
    expect(listed()).toEqual([
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Wiki",
      "Drive",
      "Equipe",
    ]);
    await choose(dialog, "Drive", "Em Mais");
    expect(state.sidebarItems).toEqual({ wiki: "always", drive: "more" });
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Wiki", "Equipe"]);
  });

  test("Painéis and the task manager are tools like the rest: Sempre brings them into the list, each line one row", async () => {
    const state = await go(noneWaiting());
    const dialog = await openSetup();
    expect([...dialog.querySelectorAll(".sidebar-setup__name")].map((n) => n.textContent)).toEqual(
      expect.arrayContaining(["Painéis", "Gerenciador de tarefas"]),
    );
    expect(chosen(dialog, "Gerenciador de tarefas")).toBe("Em Mais");
    await choose(dialog, "Gerenciador de tarefas", "Sempre");
    await choose(dialog, "Painéis", "Sempre");
    expect(sent(state)).toContainEqual(["taskManager", "always"]);
    expect(sent(state)).toContainEqual(["dashboards", "always"]);
    expect(listed()).toEqual(expect.arrayContaining(["Painéis", "Gerenciador de tarefas"]));
    expect(dialog.querySelector(".ac-dialog__foot-note")).toBeNull();
  });

  test("Código only where it has anything for me (an agent that programs, or a session of mine), or where I put it", async () => {
    const setupNames = (dialog: HTMLElement) =>
      [...dialog.querySelectorAll(".sidebar-setup__name")].map((n) => n.textContent);
    await go(noneWaiting());
    expect(inMore(await openMore())).not.toContain("Código");
    cleanup();
    await go(noneWaiting());
    expect(setupNames(await openSetup())).not.toContain("Código");
    cleanup();

    const coding = noneWaiting();
    coding.codeWork = true;
    await go(coding);
    const more = await openMore();
    expect(inMore(more)).toContain("Código");
    expect(
      within(more)
        .getByRole("link", { name: /Código/ })
        .getAttribute("href"),
    ).toBe(`/org/${ORG_ID}/code`);
    cleanup();
    await go(coding);
    expect(setupNames(await openSetup())).toContain("Código");
    cleanup();

    // Put in the list by the person: it stays there, whatever the workspace has.
    const pinned = noneWaiting();
    pinned.sidebarItems = { code: "always" };
    await go(pinned);
    expect(listed()).toContain("Código");
  });

  test("the choices couldn't be read: a choice here moves only its tool, and the server's answer shows the rest", async () => {
    const state = noneWaiting();
    state.sidebarItems = { wiki: "always", routines: "always" };
    const api = createFakeApi(state);
    api.orgs.sidebarItems = async () => {
      throw new ApiError(500, "internal", "Não deu");
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const dialog = await openSetup();
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
    await choose(dialog, "Drive", "Em Mais");
    expect(state.sidebarItems).toEqual({ wiki: "always", routines: "always", drive: "more" });
    expect(chosen(dialog, "Wiki")).toBe("Sempre");
    expect(listed()).toEqual([
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Wiki",
      "Rotinas",
      "Equipe",
    ]);
  });

  test("improvements add no waiting count and a saved shortcut cannot bring the old tool back", async () => {
    const state = noneWaiting();
    for (const p of state.proposals) Object.assign(p, { status: "pending", canDecide: true });
    // An older server may still send the former tool and its place.
    Object.assign(state, {
      sidebarItems: { proposals: "always", wiki: "always" },
      sidebarToolOrder: ["drive", "proposals", "threads"],
    });
    await go(state);
    // The tools the old order lacks go in their default places: Equipe after Calendário, after Rotinas, after Drive.
    expect(listed()).toEqual([
      "Caixa de entrada",
      "Drive",
      "Equipe",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Wiki",
    ]);
    expect(
      within(nav())
        .getByRole("link", { name: /^Caixa de entrada/ })
        .querySelector(".ac-count"),
    ).toBeNull();
    const dialog = await openSetup();
    expect(within(dialog).queryByRole("radiogroup", { name: "Melhorias dos agentes" })).toBeNull();
  });

  test("the choices are the server's: the same sidebar on every device", async () => {
    // The inbox is a tool like the rest (ADR 0310): put in More, it waits there.
    await go(seedState({ sidebarItems: { drive: "more", routines: "always", waiting: "more" } }));
    expect(listed()).toEqual(["Agentes", "Tarefas", "Missões de agentes", "Rotinas", "Equipe"]);
    expect(inMore(await openMore())).toEqual([
      "Caixa de entrada",
      "Wiki",
      "Drive",
      "Calendário",
      "Skills",
      "Painéis",
      "Gerenciador de tarefas",
    ]);
  });

  test("the server refuses: the tool goes back where it was", async () => {
    const state = seedState();
    state.sidebarItemsError = new ApiError(500, "internal", "Não deu");
    await go(state);
    const dialog = await openSetup();
    await choose(dialog, "Wiki", "Sempre");
    await settle(3);
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
  });

  test("two choices in a row, both refused: the sidebar ends as the server keeps it", async () => {
    const state = seedState();
    state.sidebarItemsError = new ApiError(500, "internal", "Não deu");
    const api = createFakeApi(state);
    const refuse = api.orgs.setSidebarItem;
    let release = () => {};
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    api.orgs.setSidebarItem = async (orgId, item, place) => {
      if (calls++ === 0) await first;
      return refuse(orgId, item, place);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const dialog = await openSetup();
    await choose(dialog, "Wiki", "Sempre");
    // The second waits for the first, and shows at once.
    await choose(dialog, "Drive", "Em Mais");
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Wiki", "Equipe"]);
    await act(async () => release());
    await settle(6);
    expect(calls).toBe(2);
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
  });

  describe("one by one, in my order", () => {
    const toolOrder = (state: State) =>
      state.calls.filter((c) => c.method === "orgs.setSidebarToolOrder").map((c) => c.args[1]);
    const tool = (name: string) =>
      toolLinks().find((a) => a.querySelector(".sidebar__item-label")?.textContent === name) as HTMLElement;
    const dataTransfer = { setData: () => {}, getData: () => "", effectAllowed: "", dropEffect: "" };

    test("the server's order: the same list on every device", async () => {
      await go(
        seedState({
          sidebarToolOrder: ["drive", "issues", "waiting", "threads", "wiki", "routines", "calendar"],
        }),
      );
      // Agentes, which the saved order lacks, goes after Inbox, where it is by default.
      expect(listed()).toEqual(["Drive", "Tarefas", "Missões de agentes", "Caixa de entrada", "Agentes", "Equipe"]);
    });

    test("Alt+Shift+↑/↓ moves a tool past its neighbour in the list, over the ones in More, and saves it", async () => {
      const state = await go(seedState({ sidebarItems: { wiki: "more" } }));
      expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
      await act(async () => fireEvent.keyDown(tool("Drive"), { key: "ArrowUp", altKey: true, shiftKey: true }));
      await settle(3);
      // Wiki waits in More between Missões de agentes and Drive: one press is one step in the column.
      expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Drive", "Missões de agentes", "Equipe"]);
      expect(toolOrder(state)).toEqual([
        [
          "home",
          "waiting",
          "support",
          "apps",
          "threads",
          "agents",
          "issues",
          "drive",
          "missions",
          "wiki",
          "routines",
          "calendar",
          "team",
          "skills",
          "dashboards",
          "code",
          "taskManager",
          "appStore",
        ],
      ]);
      expect(tool("Drive").getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+ArrowUp Alt+Shift+ArrowDown");
      // At the top (Início, first by default), up does nothing; an arrow alone moves nothing.
      await act(async () => fireEvent.keyDown(tool("Início"), { key: "ArrowUp", altKey: true, shiftKey: true }));
      await act(async () => fireEvent.keyDown(tool("Tarefas"), { key: "ArrowDown" }));
      await settle(3);
      expect(toolOrder(state)).toHaveLength(1);
    });

    test("a tool dragged onto another goes before or after it, and saves it", async () => {
      const state = await go();
      await act(async () => fireEvent.dragStart(tool("Drive"), { dataTransfer }));
      const over = createEvent.dragOver(tool("Tarefas"), { dataTransfer });
      // happy-dom's DragEvent is a plain Event: no clientY from the init (a 0-tall box: 0 is its top half).
      Object.defineProperty(over, "clientY", { value: 0 });
      await act(async () => fireEvent(tool("Tarefas"), over));
      expect(tool("Tarefas").getAttribute("data-drop")).toBe("before");
      await act(async () => fireEvent.drop(tool("Tarefas"), { dataTransfer }));
      await settle(3);
      expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Drive", "Tarefas", "Missões de agentes", "Equipe"]);
      expect(tool("Tarefas").getAttribute("data-drop")).toBeNull();

      await act(async () => fireEvent.keyDown(tool("Drive"), { key: "ArrowDown", altKey: true, shiftKey: true }));
      await settle(3);
      expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Drive", "Missões de agentes", "Equipe"]);
      // Moved down, its node is re-inserted: the focus comes back to it.
      expect(document.activeElement === tool("Drive")).toBe(true);
      // Wiki stays where the steps left it, in More: the order is Drive's own spot now, not the default's.
      expect(toolOrder(state).at(-1)).toEqual([
        "home",
        "waiting",
        "support",
        "apps",
        "threads",
        "agents",
        "issues",
        "drive",
        "missions",
        "wiki",
        "routines",
        "calendar",
        "team",
        "skills",
        "dashboards",
        "code",
        "taskManager",
        "appStore",
      ]);
    });

    test("Personalizar lists the tools in my order, with Mover para cima / para baixo; Restaurar o padrão resets it", async () => {
      const state = await go(noneWaiting());
      const dialog = await openSetup();
      const names = () =>
        [...dialog.querySelectorAll(".sidebar-setup:not(.sidebar-setup--order) .sidebar-setup__name")].map(
          (n) => n.textContent,
        );
      // Início and the inbox are of them (ADR 0310), first by default, and the app store last.
      expect(names().slice(0, 4)).toEqual(["Início", "Caixa de entrada", "Agentes", "Tarefas"]);
      expect(names().at(-1)).toBe("Loja de apps");
      expect(
        (within(dialog).getByRole("button", { name: "Mover para cima: Início" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (within(dialog).getByRole("button", { name: "Mover para baixo: Loja de apps" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      const up = () => click(within(dialog).getByRole("button", { name: "Mover para cima: Drive" }));
      await up();
      await up();
      await up();
      expect(names().slice(0, 5)).toEqual(["Início", "Caixa de entrada", "Agentes", "Drive", "Tarefas"]);
      await up();
      await up();
      // At the top its up arrow turns off: the focus goes to the row's down arrow, not out of the dialog.
      await up();
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Mover para baixo: Drive" })).toBe(
        true,
      );
      expect(rows()).toEqual([
        "Drive",
        "Início",
        "Caixa de entrada",
        "Agentes",
        "Tarefas",
        "Missões de agentes",
        "Equipe",
        "Loja de apps",
      ]);
      await click(within(dialog).getByRole("button", { name: "Mover para baixo: Drive" }));
      expect(rows().slice(0, 3)).toEqual(["Início", "Drive", "Caixa de entrada"]);
      const reset = within(dialog).getByRole("button", { name: "Restaurar o padrão" }) as HTMLButtonElement;
      expect(reset.disabled).toBe(false);
      await click(reset);
      expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
      expect(toolOrder(state).at(-1)).toBeNull();
      expect(state.sidebarToolOrder).toBeUndefined();
    });
  });
});

describe("Agentes, a tool like the rest", () => {
  test("in sight after Inbox by default; Personalizar offers it, Em Mais takes it out of sight", async () => {
    const state = await go(noneWaiting());
    expect(rows().slice(0, 4)).toEqual(["Início", "Caixa de entrada", "Agentes", "Tarefas"]);
    expect(within(nav()).getByRole("link", { name: "Agentes" }).getAttribute("href")).toBe(`/org/${ORG_ID}/agents`);
    const dialog = await openSetup();
    expect(chosen(dialog, "Agentes")).toBe("Sempre");
    // No count, so no "Quando tiver algo".
    expect(
      within(within(dialog).getByRole("radiogroup", { name: "Agentes" }))
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Sempre", "Em Mais"]);
    await choose(dialog, "Agentes", "Em Mais");
    expect(sent(state)).toEqual([["agents", "more"]]);
    expect(listed()).toEqual(["Caixa de entrada", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
    await click(within(dialog).getByRole("button", { name: "Restaurar o padrão" }));
    expect(listed()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
  });

  test("in More it opens the agents' directory from there", async () => {
    await go(noneWaiting({ sidebarItems: { agents: "more" } }));
    expect(listed()).not.toContain("Agentes");
    const more = await openMore();
    expect(inMore(more)[0]).toBe("Agentes");
    expect(
      within(more)
        .getByRole("link", { name: /Agentes/ })
        .getAttribute("href"),
    ).toBe(`/org/${ORG_ID}/agents`);
  });

  test("an order saved before Agentes was a tool shows it in its default place, after Inbox", async () => {
    await go(
      noneWaiting({
        sidebarToolOrder: [
          "waiting",
          "drive",
          "threads",
          "issues",
          "wiki",
          "routines",
          "calendar",
          "team",
          "skills",
          "dashboards",
          "code",
          "taskManager",
        ],
      }),
    );
    expect(listed()).toEqual(["Caixa de entrada", "Drive", "Agentes", "Tarefas", "Missões de agentes", "Equipe"]);
  });
});

describe("Início and the app store, tools like the rest", () => {
  const storeOpen = () => document.querySelector(".app-store") !== null;

  test("in sight by default, Início first and the app store last, right above More; the store opens over the page", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(noneWaiting()) });
    await settle(8);
    const before = router.state.location.pathname;
    expect(rows()).toEqual([
      "Início",
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Drive",
      "Equipe",
      "Loja de apps",
    ]);
    const home = within(nav()).getByRole("link", { name: "Início" });
    expect(home.getAttribute("href")).toBe(`/org/${ORG_ID}/home`);
    const store = within(nav()).getByRole("link", { name: "Loja de apps" });
    // ADR 0016, addendum of 2026-12-13: right above More. Its icon is the store's (three apps and a plus), not a plug.
    expect(store.nextElementSibling).toBe(within(nav()).getByRole("button", { name: "Mais" }));
    expect(store.querySelector("path")?.getAttribute("d")).toBe(icons.apps[3]?.[1].d);
    expect(store.getAttribute("draggable")).toBe("true");
    await click(store);
    await settle(6);
    expect(storeOpen()).toBe(true);
    expect(router.state.location.pathname).toBe(before);
  });

  test("Personalizar offers both, Sempre or Em Mais; from More the store opens over the page and Início opens its page; Restaurar o padrão brings them back", async () => {
    const state = noneWaiting();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const dialog = await openSetup();
    for (const tool of ["Início", "Loja de apps"]) {
      expect(chosen(dialog, tool)).toBe("Sempre");
      // No count, so no "Quando tiver algo".
      expect(
        within(within(dialog).getByRole("radiogroup", { name: tool }))
          .getAllByRole("radio")
          .map((r) => r.textContent),
      ).toEqual(["Sempre", "Em Mais"]);
    }
    await choose(dialog, "Início", "Em Mais");
    await choose(dialog, "Loja de apps", "Em Mais");
    expect(sent(state)).toEqual([
      ["home", "more"],
      ["appStore", "more"],
    ]);
    expect(rows()).toEqual(["Caixa de entrada", "Agentes", "Tarefas", "Missões de agentes", "Drive", "Equipe"]);
    await act(async () => fireEvent.keyDown(dialog, { key: "Escape" }));
    await settle(3);

    // In More, in their default order: Início first, the app store last.
    const before = router.state.location.pathname;
    let more = await openMore();
    const lines = inMore(more);
    expect(lines[0]).toBe("Início");
    expect(lines.at(-1)).toBe("Loja de apps");
    await click(within(more).getByRole("link", { name: /Loja de apps/ }));
    await settle(6);
    expect(storeOpen()).toBe(true);
    expect(screen().queryByRole("dialog", { name: "Mais" })).toBeNull();
    expect(router.state.location.pathname).toBe(before);
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(4);

    more = await openMore();
    const home = within(more).getByRole("link", { name: /Início/ });
    expect(home.getAttribute("href")).toBe(`/org/${ORG_ID}/home`);
    await click(home);
    await settle(4);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/home`);
    // Its page open, More keeps its row in sight under it, as any tool's.
    expect(nav().querySelector(".sidebar__more-active > a")?.getAttribute("href")).toBe(`/org/${ORG_ID}/home`);

    const setup = await openSetup();
    await click(within(setup).getByRole("button", { name: "Restaurar o padrão" }));
    expect(sent(state).at(-1)).toEqual([{}]);
    expect(rows()[0]).toBe("Início");
    expect(rows().at(-1)).toBe("Loja de apps");
  });

  test("collapsed, both are tiles of the strip where the person puts them; the store's opens over the page", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const before = router.state.location.pathname;
    await collapse();
    expect(tiles()[0]).toBe("Início");
    const tile = within(column()).getByRole("link", { name: "Loja de apps" });
    expect(tile.nextElementSibling).toBe(within(column()).getByRole("button", { name: "Mais" }));
    expect(tile.querySelector(".sidebar__item-label")).toBeNull();
    await click(tile);
    await settle(6);
    expect(storeOpen()).toBe(true);
    expect(router.state.location.pathname).toBe(before);
  });

  test("an order saved before they were tools shows them where their fixed rows were", async () => {
    await go(
      noneWaiting({
        sidebarToolOrder: [
          "drive",
          "waiting",
          "threads",
          "agents",
          "issues",
          "wiki",
          "routines",
          "calendar",
          "team",
          "skills",
          "dashboards",
          "code",
          "taskManager",
        ],
      }),
    );
    expect(rows()).toEqual([
      "Início",
      "Drive",
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Equipe",
      "Loja de apps",
    ]);
  });
});

describe("the sidebar's parts", () => {
  test("the fixed order, each part in a block of its own; sectors show nowhere in the list (ADR 0260)", async () => {
    const state = seedState();
    const engineering = "00000000-0000-4000-8000-0000000000f1";
    state.agentGroups = [...(state.agentGroups ?? []), { id: engineering, name: "Engenharia", agentIds: [] }];
    for (const c of state.channels) if (c.id === ENG_ID) c.groupId = engineering;
    await go(state);
    const blocks = [...nav().querySelectorAll(".sidebar__scroll > .sidebar__block")].map((b) =>
      b.getAttribute("data-section"),
    );
    // No Favoritos until there is one: Walter made no agent of his own to start it with.
    expect(blocks).toEqual(["tools", "channels", "people"]);
    expect(within(nav()).queryByRole("button", { name: "Engenharia" })).toBeNull();
    expect(within(nav()).getByRole("link", { name: "Agentes" }).getAttribute("href")).toBe(`/org/${ORG_ID}/agents`);
    // #eng, in a sector, is one of Canais' channels.
    const canais = within(nav()).getByRole("button", { name: "Canais" }).closest(".sidebar__section") as HTMLElement;
    expect(within(canais).getByRole("link", { name: /eng/ })).toBeTruthy();
    expect(nav().querySelector(".ac-rolemark")).toBeNull();
  });
});

describe("one panel, each person's way (ADR 0310)", () => {
  const view = (over: Record<string, unknown>) =>
    ({ agentSort: "workspace", pins: null, ...over }) as unknown as NonNullable<State["sidebarView"]>;
  const blocks = () =>
    [...nav().querySelectorAll(".sidebar__scroll > .sidebar__block")].map((b) => b.getAttribute("data-section"));

  test("compact: the tools are a row of tiles on top, their names in their tips; ← and → move between them", async () => {
    await go(noneWaiting({ sidebarView: view({ toolsMode: "compact" }) }));
    const row = within(nav()).getByRole("toolbar", { name: "Ferramentas" });
    expect(row.className).toBe("sidebar__tiles");
    expect(row.getAttribute("aria-orientation")).toBe("horizontal");
    expect(row.closest(".sidebar__block")?.getAttribute("data-section")).toBe("tools");
    const names = [...row.querySelectorAll(":scope > a.sidebar__tile")].map(
      (a) => a.getAttribute("aria-label")?.split(",")[0],
    );
    expect(names).toEqual([
      "Início",
      "Caixa de entrada",
      "Agentes",
      "Tarefas",
      "Missões de agentes",
      "Drive",
      "Equipe",
      "Loja de apps",
    ]);
    expect(row.querySelector(".sidebar__item-label")).toBeNull();
    expect(within(row).getByRole("button", { name: "Mais" })).toBeTruthy();
    const home = within(row).getByRole("link", { name: "Início" });
    home.focus();
    await act(async () => fireEvent.keyDown(home, { key: "ArrowRight" }));
    expect(document.activeElement?.getAttribute("aria-label")?.split(",")[0]).toBe("Caixa de entrada");
    await act(async () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowLeft" }));
    expect(document.activeElement === home).toBe(true);
    await act(async () => fireEvent.keyDown(home, { key: "End" }));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mais");
    // Still no column: the panel is one.
    expect(nav().querySelector(".sidebar__col")).toBeNull();
  });

  test("section: the tools are a block that closes like the others, saying how many wait on me", async () => {
    await go({ ...seedState({ sidebarView: view({ toolsMode: "section" }) }), waitingThreads: 2 });
    const toggle = within(nav()).getByRole("button", { name: "Ferramentas" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const part = toggle.closest(".sidebar__section") as HTMLElement;
    expect(part.closest(".sidebar__block")?.getAttribute("data-section")).toBe("tools");
    expect(within(part).getByRole("link", { name: /^Tarefas/ })).toBeTruthy();
    expect(part.querySelector(".sidebar__section-head .ac-count")).toBeNull();
    await click(toggle);
    expect(part.getAttribute("data-open")).toBe("false");
    // Legacy thread counts must never duplicate Inbox attention.
    expect(part.querySelector(".sidebar__section-head .ac-count")).toBeNull();
  });

  test("the blocks follow my order: Mensagens diretas first, for example", async () => {
    await go(
      seedState({ sidebarView: view({ blocks: ["dms", "channels", "tools", "favorites", "alerts", "others"] }) }),
    );
    expect(blocks()).toEqual(["people", "channels", "tools"]);
  });

  test("Outros canais is a block of its own, last by default: one row with the count, its menu lists them", async () => {
    const state = seedState();
    state.channels.push({
      id: "ch-hidden",
      name: "board",
      topic: "",
      visibility: "private",
      isMember: false,
      seenAsAdmin: true,
      createdAt: "2026-09-01T10:00:00Z",
    });
    await go(state);
    expect(blocks()).toEqual(["tools", "channels", "people", "others"]);
    const block = nav().querySelector('.sidebar__block[data-section="others"]') as HTMLElement;
    const row = within(block).getByRole("button", { name: /Outros canais/ });
    expect(row.textContent).toContain("1");
    const canais = within(nav()).getByRole("button", { name: "Canais" }).closest(".sidebar__section") as HTMLElement;
    expect(within(canais).queryByRole("button", { name: /Outros canais/ })).toBeNull();
    await act(async () => fireEvent.pointerDown(row, { button: 0, ctrlKey: false }));
    await settle(4);
    expect(screen().getAllByRole("menu")[0]?.textContent).toContain("board");
  });

  test("Personalizar: how the tools show and the blocks' order, saved in my view; Restaurar ordem padrão", async () => {
    const state = await go(noneWaiting());
    const dialog = await openSetup();
    const mode = within(dialog).getByRole("radiogroup", { name: "Como as ferramentas aparecem" });
    expect(
      within(mode)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Lista", "Compacta", "Seção"]);
    expect(chosen(dialog, "Como as ferramentas aparecem")).toBe("Lista");
    await click(within(mode).getByRole("radio", { name: "Compacta" }));
    expect(state.sidebarView?.toolsMode).toBe("compact");
    expect(nav().querySelector(".sidebar__tiles")).not.toBeNull();

    const order = () =>
      [...dialog.querySelectorAll(".sidebar-setup--order .sidebar-setup__name")].map((n) => n.textContent);
    expect(order()).toEqual(["Ferramentas", "Favoritos", "Canais", "Alertas", "Mensagens diretas", "Outros canais"]);
    const restore = within(dialog).getByRole("button", { name: "Restaurar ordem padrão" }) as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    expect(
      (within(dialog).getByRole("button", { name: "Mover para cima: Ferramentas" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await click(within(dialog).getByRole("button", { name: "Mover para cima: Canais" }));
    await click(within(dialog).getByRole("button", { name: "Mover para cima: Canais" }));
    expect(order().slice(0, 3)).toEqual(["Canais", "Ferramentas", "Favoritos"]);
    expect(state.sidebarView?.blocks).toEqual(["channels", "tools", "favorites", "alerts", "dms", "others"]);
    expect(blocks()).toEqual(["channels", "tools", "people"]);
    expect(restore.disabled).toBe(false);
    await click(restore);
    expect(state.sidebarView?.blocks).toBeNull();
    expect(blocks()).toEqual(["tools", "channels", "people"]);
  });
});
