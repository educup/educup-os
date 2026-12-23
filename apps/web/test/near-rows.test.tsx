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
