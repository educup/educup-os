import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { countDraws } from "./renders";

beforeEach(async () => {
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(8);
  draws = countDraws(app.container);
});
afterEach(() => cleanup());

let draws: ReturnType<typeof countDraws>;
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

  test("pressed by a screen reader, with no focus and no pointer, it builds the bar and enters it", async () => {
    await act(async () => within(bar()).getByRole("button").click());
    expect(names()).toEqual(WHOLE);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Reagir");
  });
});
