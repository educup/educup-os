import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys, type Member } from "@agenteschat/client";
import { act, cleanup, within } from "@testing-library/react";
import { toggleSidebar } from "@/components/sidebar-state";
import { ADA_ID, createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/**
 * The sidebar's rows out of sight: links with a name, completed as they come near, and a channel's buttons
 * as its row is reached.
 */

const undo: (() => void)[] = [];
let near: (el: Element) => void = () => {};
let observers = 0;
const observed = new Set<Element>();
/** Where rows stand: the list shows 700px, and the people's and agents' rows are far below it. */
let farBelow = true;

beforeEach(() => {
  observers = 0;
  observed.clear();
  farBelow = true;
  const real = globalThis.IntersectionObserver;
  class Watch {
    constructor(
      readonly tell: IntersectionObserverCallback,
      readonly o?: IntersectionObserverInit,
    ) {
      if (!this.ours) return;
      observers += 1;
      near = (target) => tell([{ target, isIntersecting: true } as IntersectionObserverEntry], this as never);
    }
    get ours() {
      return (this.o?.root as Element | undefined)?.classList?.contains("sidebar__scroll") === true;
    }
    observe(el: Element) {
      if (this.ours) observed.add(el);
    }
    unobserve(el: Element) {
      observed.delete(el);
    }
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  globalThis.IntersectionObserver = Watch as never;
  const rect = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches(".sidebar__scroll")) return new DOMRect(0, 0, 300, 700);
    const dm = this.closest(".sidebar__scroll") && this.matches('a[href*="/dm/"]');
    return new DOMRect(0, dm && farBelow ? 2000 : 100, 300, 40);
  });
  undo.push(
    () => rect.mockRestore(),
    () => {
      globalThis.IntersectionObserver = real;
    },
  );
});
afterEach(() => {
  cleanup();
  for (const back of undo.splice(0)) back();
  localStorage.clear();
});

const nav = () => document.getElementById("app-nav") as HTMLElement;
const link = (path: string) => nav().querySelector<HTMLElement>(`a[href$="${path}"]`) as HTMLElement;
const joao = () => link("/dm/person/u-joao");
const ada = () => link(`/dm/agent/${ADA_ID}`);
async function open() {
  const state = seedState();
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 30, unread: 2, body: "Separei três ideias" });
  seedDm(state, { type: "person", id: "u-joao" }, { ago: 90, body: "Viu o orçamento?" });
  const app = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(12);
  return app;
}

describe("a row out of sight", () => {
  test("is a link with its name, role and count, no face yet; near, it is whole, and one observer watches them all", async () => {
    await open();
    expect(observers).toBe(1);
    expect(joao().textContent?.trim()).toStartWith("João");
    expect(joao().querySelector(".ac-avatar")?.childElementCount).toBe(0);
    expect(ada().textContent).toContain("Ada");
    expect(ada().textContent).toContain("Dev");
    expect(within(ada()).getByText("2 mensagens não lidas").className).toBe("ac-visually-hidden");
    const watched = joao();
    await act(async () => near(watched));
    expect(joao().querySelector(".ac-avatar")?.childElementCount).toBeGreaterThan(0);
    expect(joao().textContent).toContain("Viu o orçamento?");
    expect(observed.has(watched)).toBe(false);
    expect(ada().querySelector(".ac-avatar")?.childElementCount).toBe(0);
  });

  test("the focus on it completes it and stays on it", async () => {
    await open();
    await act(async () => joao().focus());
    await settle(2);
    expect(joao().querySelector(".ac-avatar")?.childElementCount).toBeGreaterThan(0);
    expect(document.activeElement).toBe(joao());
  });

  test("on the icon rail every row is whole, one that joins later too: it is its face alone there", async () => {
    const { services } = await open();
    await act(async () => toggleSidebar());
    undo.push(toggleSidebar);
    await settle(2);
    expect(nav().dataset.rail).toBe("true");
    await act(async () =>
      services.queryClient.setQueryData<Member[]>(keys.members(ORG_ID), (list) =>
        list?.concat({ ...(list[0] as Member), userId: "u-nova", name: "Nova Pessoa", handle: "nova" }),
      ),
    );
    await settle(2);
    for (const row of [joao(), ada(), link("/dm/person/u-nova")])
      expect(row.querySelector(".ac-avatar")?.childElementCount).toBeGreaterThan(0);
  });

  test("in sight as the list comes in, it is whole at once", async () => {
    farBelow = false;
    await open();
    for (const row of [joao(), ada()]) expect(row.querySelector(".ac-avatar")?.childElementCount).toBeGreaterThan(0);
  });
});

test("a channel's buttons come with the pointer or the focus on its row, and are there on the open one", async () => {
  await open();
  const buttons = (id: string) =>
    [...nav().querySelectorAll(`[data-channel-row="${id}"] .sidebar__row-acts button`)].map((b) =>
      b.getAttribute("aria-label"),
    );
  const both = ["Adicionar pessoas ou agentes", "Configurações do canal"];
  expect(buttons(GENERAL_ID)).toEqual(both);
  await act(async () => link(`/c/${ENG_ID}`).focus());
  await settle(1);
  expect(buttons(ENG_ID)).toEqual(both);
});
