import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* A long list draws whole only the rows near the screen (`useNearRow`): the rest keep their words, their names and the
   controls always on show, and are whole before they are reached. */

type Tell = (entries: { isIntersecting: boolean; target: Element }[]) => void;
/** What each row far from the screen tells once it comes near. */
const watched = new Map<Element, Tell>();
const native = globalThis.IntersectionObserver;
beforeAll(() => {
  globalThis.IntersectionObserver = class {
    constructor(readonly tell: Tell) {}
    observe(row: Element) {
      watched.set(row, this.tell);
    }
    unobserve(row: Element) {
      watched.delete(row);
    }
    disconnect() {
      for (const [row, tell] of watched) if (tell === this.tell) watched.delete(row);
    }
  } as unknown as typeof IntersectionObserver;
});
afterAll(() => {
  globalThis.IntersectionObserver = native;
});
afterEach(() => {
  cleanup();
  watched.clear();
  localStorage.clear();
});

/** The next frame, when the page finds what scrolls its new rows. */
const frame = () => act(() => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0))));
const comeNear = async (row: Element) => {
  await act(async () => watched.get(row)?.([{ isIntersecting: true, target: row }]));
  await settle(2);
};
const LONG = 40;

describe("Threads", () => {
  const open = async () => {
    const api = createFakeApi(seedState());
    for (let n = 0; n < LONG; n++)
      await api.threads.create(ORG_ID, {
        channelId: ENG_ID,
        firstMessageId: "m1",
        lastMessageId: "m1",
        title: `Assunto ${n}`,
      });
    await renderApp(`/org/${ORG_ID}/threads`, { api });
    await settle(6);
    await frame();
  };
  const rows = () => [...document.querySelectorAll<HTMLElement>(".thread-row")];

  test("a row far down keeps its title and its box, and gets its actions when it comes near", async () => {
    await open();
    const [first, last] = [rows()[0], rows().at(-1)] as [HTMLElement, HTMLElement];
    expect(rows().length).toBeGreaterThanOrEqual(LONG);
    expect(within(first).getByRole("button", { name: /^Mais ações/ })).toBeTruthy();
    const title = last.getAttribute("aria-label") ?? "";
    expect(within(last).getByRole("button", { name: title })).toBeTruthy();
    expect(within(last).getByRole("checkbox")).toBeTruthy();
    expect(within(last).queryByRole("button", { name: /^Mais ações/ })).toBeNull();
    await comeNear(last);
    expect(within(last).getByRole("button", { name: /^Mais ações/ })).toBeTruthy();
    // Whole once, it is watched no more.
    expect(watched.has(last)).toBe(false);
  });

  test("a row far down can be picked before it was ever drawn whole", async () => {
    await open();
    const last = rows().at(-1) as HTMLElement;
    await act(async () => fireEvent.click(within(last).getByRole("checkbox")));
    expect(last.classList.contains("is-picked")).toBe(true);
  });
});

describe("Tarefas", () => {
  const open = async () => {
    const api = createFakeApi(seedState());
    for (let n = 0; n < LONG; n++) await api.issues.create(ORG_ID, { title: `Tarefa longa ${n}` });
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    await frame();
  };
  const far = () => {
    const card = [...document.querySelectorAll<HTMLElement>("[data-card]")].findLast((c) => watched.has(c));
    if (!card) throw new Error("every card is whole");
    return card;
  };

  test("a card far down its column says its number and title, in sight and by name, and is whole when it comes near", async () => {
    await open();
    const card = far();
    const number = card.dataset.card;
    const title = card.querySelector(".issue-card__title")?.textContent ?? "";
    expect(title).not.toBe("");
    expect(card.textContent).toContain(`#${number}`);
    expect(card.getAttribute("aria-label")).toContain(title);
    expect(card.querySelector(".ac-factline__fact")).toBeNull();
    await comeNear(card);
    expect(card.querySelector(".ac-factline__fact")?.textContent).toBe(`#${number}`);
  });

  test("picked with the keyboard, a card far down moves whole, and stays so in its new column", async () => {
    await open();
    const card = far();
    const number = card.dataset.card;
    const now = () => document.querySelector<HTMLElement>(`[data-card="${number}"]`) as HTMLElement;
    card.focus();
    await act(async () => fireEvent.keyDown(card, { key: " " }));
    await settle(2);
    expect(now().querySelector(".ac-factline__fact")).toBeTruthy();
    await act(async () => fireEvent.keyDown(now(), { key: "ArrowRight" }));
    await act(async () => fireEvent.keyDown(now(), { key: " " }));
    await settle(6);
    expect(now().querySelector(".ac-factline__fact")).toBeTruthy();
  });
});

describe("Drive", () => {
  const open = async (view: "grid" | "list" = "grid") => {
    localStorage.setItem("agentes.drive.view", view);
    const api = createFakeApi(seedState());
    for (let n = 0; n < LONG; n++)
      await api.artifacts.upload(ORG_ID, new File([`nota ${n}`], `nota-${n}.txt`, { type: "text/plain" }));
    await renderApp(`/org/${ORG_ID}/drive`, { api });
    await settle(8);
    await frame();
  };
  const items = () => [...document.querySelectorAll<HTMLElement>(".drive-card, .drive-list > .drive-row")];
  const farItem = () => items().findLast((el) => watched.has(el)) as HTMLElement;

  test("a card far down keeps its title, its box and who made it; its icon and face come when it is near", async () => {
    await open();
    const card = farItem();
    const title = card.querySelector(".drive-card__title")?.textContent ?? "";
    expect(within(card).getByRole("button", { name: title })).toBeTruthy();
    expect(within(card).getByRole("checkbox", { name: `Selecionar ${title}` })).toBeTruthy();
    expect(card.querySelector(".drive-card__name")?.textContent).not.toBe("");
    expect(card.querySelector(".drive-card__kind svg")).toBeNull();
    expect(card.querySelector(".ac-avatar")).toBeNull();
    // Its picture's box holds its place meanwhile.
    expect(card.querySelector(".drive-pv")).toBeTruthy();
    await comeNear(card);
    expect(card.querySelector(".drive-card__kind svg")).toBeTruthy();
    expect(card.querySelector(".ac-avatar")).toBeTruthy();
  });

  test("the whole list is picked at once, with the rows never drawn whole", async () => {
    await open("list");
    const total = items().length;
    expect(total).toBeGreaterThanOrEqual(LONG);
    expect(within(farItem()).queryByRole("button", { name: /^Mais ações/ })).toBeNull();
    await act(async () => fireEvent.keyDown(document.body, { key: "a", ctrlKey: true }));
    expect(items().filter((el) => el.classList.contains("drive-row--selected")).length).toBe(total);
  });

  test("the file menu of any card is the page's own, with that card's file", async () => {
    await open();
    const card = farItem();
    const title = card.querySelector(".drive-card__title")?.textContent ?? "";
    await act(async () => fireEvent.contextMenu(card, { clientX: 5, clientY: 5 }));
    await settle(2);
    const menu = within(screen().getByRole("menu"));
    expect(menu.getByText(title)).toBeTruthy();
    await act(async () => fireEvent.click(menu.getByRole("menuitem", { name: "Compartilhar" })));
    await settle(4);
    expect(screen().getByRole("dialog").textContent).toContain(title);
  });
});
