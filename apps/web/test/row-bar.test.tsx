import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { keys } from "@agenteschat/client";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { flushSync } from "react-dom";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { countDraws } from "./renders";

beforeEach(async () => {
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(8);
  client = app.services.queryClient;
  draws = countDraws(app.container);
});
afterEach(() => cleanup());

let draws: ReturnType<typeof countDraws>;
let client: QueryClient;
const bar = () => screen().getByRole("toolbar", { name: "Ações da mensagem de João" });
const row = () => bar().closest(".ac-msg") as HTMLElement;
const names = () =>
  within(bar())
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));
const WHOLE = ["Reagir", "Responder", "Responder em thread", "Mais ações da mensagem"];

describe("a message's bar of actions", () => {
  test("until its row is reached, one button stands for it in its toolbar, in the keys' order", () => {
    expect(names()).toEqual(["Mais ações da mensagem"]);
    expect(within(bar()).getByRole("button").tabIndex).toBe(0);
  });

  test("the pointer over any part of the row, or a finger on it, builds it, drawing no row; it stays", async () => {
    const words = row().querySelector(".ac-msg__text") as HTMLElement;
    await act(async () => fireEvent.pointerOver(words));
    expect(names()).toEqual(WHOLE);
    expect(draws.of("MessageRow")).toBe(0);
    // Only that row's.
    const others = [...document.querySelectorAll(".ac-msg__actions")].filter((b) => b !== bar());
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((b) => b.querySelectorAll("button").length === 1)).toBe(true);
    await act(async () => fireEvent.pointerOver(document.body));
    expect(names()).toEqual(WHOLE);
  });

  test("the focus on something else in the row builds it before the next Tab, and keeps the focus there", async () => {
    const face = row().querySelector<HTMLElement>(".profile-trigger--name") as HTMLElement;
    await act(async () => face.focus());
    expect(names()).toEqual(WHOLE);
    expect(document.activeElement).toBe(face);
  });

  test("Tab into it lands on its first button, Shift+Tab on its last: never on the page", async () => {
    const stand = () => within(bar()).getByRole("button");
    const before = document.createElement("button");
    row().before(before);
    before.focus();
    await act(async () => stand().focus());
    expect(names()).toEqual(WHOLE);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Reagir");
    before.remove();
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const composer = document.querySelector<HTMLElement>(".ac-composer textarea") as HTMLElement;
    composer.focus();
    await act(async () => stand().focus());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mais ações da mensagem");
    expect(bar().contains(document.activeElement)).toBe(true);
  });

  test("a browser, which draws the bar before the button hears of its focus, lands on the same ends", async () => {
    // What a browser does between two listeners of one event, and `focus()` from a script never does.
    const between = () => flushSync(() => {});
    const composer = document.querySelector<HTMLElement>(".ac-composer textarea") as HTMLElement;
    const stand = within(bar()).getByRole("button");
    composer.focus();
    document.addEventListener("focusin", between, { capture: true, once: true });
    await act(async () => stand.focus());
    expect(stand.isConnected).toBe(false);
    expect(names()).toEqual(WHOLE);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mais ações da mensagem");
  });

  test("pressed by a screen reader, with no focus and no pointer, it builds the bar and enters it", async () => {
    await act(async () => within(bar()).getByRole("button").click());
    expect(names()).toEqual(WHOLE);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Reagir");
  });
});

describe("a row nobody reached yet", () => {
  test("a right click with no pointer over it first opens its menu, whole", async () => {
    await act(async () => fireEvent.contextMenu(row().querySelector(".ac-msg__text") as HTMLElement));
    const menu = screen().getByRole("menu");
    for (const name of ["Copiar texto", "Copiar link"]) expect(menu.textContent).toContain(name);
  });

  test("a finger held on it opens the same menu", async () => {
    const words = row().querySelector(".ac-msg__text") as HTMLElement;
    await act(async () => fireEvent.pointerDown(words, { pointerType: "touch", clientX: 5, clientY: 5 }));
    await act(() => Bun.sleep(560));
    expect(screen().getByRole("menu").textContent).toContain("Copiar texto");
  });

  test("↑ in an empty composer edits my last message", async () => {
    cleanup();
    const state = seedState();
    const mine = state.me?.user.id as string;
    state.messages.push({
      ...(state.messages.find(
        (m) => m.channelId === ENG_ID && m.author.type === "person",
      ) as (typeof state.messages)[0]),
      id: "m-mine",
      body: "a minha última",
      author: { type: "person", id: mine },
      createdAt: new Date(Date.now() - 1000).toISOString(),
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const box = document.querySelector<HTMLTextAreaElement>(".ac-composer textarea") as HTMLTextAreaElement;
    await act(async () => box.focus());
    await act(async () => fireEvent.keyDown(box, { key: "ArrowUp" }));
    await settle(4);
    const words = within(screen().getByRole("dialog")).getByDisplayValue<HTMLTextAreaElement>("a minha última");
    // Ready to type, after the last word.
    expect(document.activeElement).toBe(words);
    expect(words.selectionStart).toBe(words.value.length);
  });

  test("a reaction that comes shows its pill, and taken back it goes, for good", async () => {
    const id = row().dataset.messageId as string;
    const key = keys.reactions(ORG_ID, id);
    const pills = () => within(row()).queryByRole("group", { name: "Reações" });
    expect(pills()).toBeNull();
    await act(async () => void client.setQueryData(key, [{ reaction: "🎉", count: 1, userIds: ["u-x"] }]));
    await settle(2);
    expect(pills()?.textContent).toContain("🎉");
    await act(async () => void client.setQueryData(key, []));
    await settle(2);
    expect(pills()).toBeNull();
    // Still read, or the cache would drop it and the ones the message came with would be back.
    expect(client.getQueryCache().find({ queryKey: key })?.getObserversCount()).toBe(1);
  });
});

test("a message just sent has its bar under the pointer too: it had none while it was on its way", async () => {
  const box = screen().getByRole("combobox", { name: "Mensagem para #eng" });
  await act(async () => fireEvent.change(box, { target: { value: "subo as dez" } }));
  await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
  await settle(4);
  const row = screen().getByText("subo as dez").closest("article") as HTMLElement;
  await act(async () => fireEvent.pointerOver(row));
  await settle(1);
  expect(within(row).getByRole("button", { name: "Reagir" })).toBeTruthy();
});

test("a message the pointer was already on while it was being sent has its bar once it is, without a move", async () => {
  const box = screen().getByRole("combobox", { name: "Mensagem para #eng" });
  await act(async () => fireEvent.change(box, { target: { value: "subo as onze" } }));
  // Under the pointer from the moment it is drawn, whatever the browser says of it.
  const matches = HTMLElement.prototype.matches;
  HTMLElement.prototype.matches = function (this: HTMLElement, selector: string) {
    if (selector === ":hover") return this.closest("article")?.textContent?.includes("subo as onze") ?? false;
    return matches.call(this, selector);
  } as typeof matches;
  try {
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(4);
    const row = screen().getByText("subo as onze").closest("article") as HTMLElement;
    expect(within(row).getByRole("button", { name: "Reagir" })).toBeTruthy();
  } finally {
    HTMLElement.prototype.matches = matches;
  }
});
