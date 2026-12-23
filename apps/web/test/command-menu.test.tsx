import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { countDraws } from "./renders";

/* The ⌘K palette exists only while it is open: closed, it asks for nothing and keeps nothing of the last search. */

afterEach(() => cleanup());

const press = (key: string, target: Window | Element = window) =>
  act(async () => {
    fireEvent.keyDown(target, key === "k" ? { key, metaKey: true } : { key });
  });
const field = () => screen().queryByRole("combobox", { name: "Ir para, ou pedir a um agente" });
const options = () => within(screen().getByRole("listbox", { name: "Resultados" })).getAllByRole("option");

async function openTasks() {
  const api = createFakeApi(seedState());
  let wikiReads = 0;
  const tree = api.wiki.tree;
  api.wiki.tree = (...args: Parameters<typeof tree>) => {
    wikiReads += 1;
    return tree(...args);
  };
  await renderApp(`/org/${ORG_ID}/issues`, { api });
  await settle(6);
  return { wikiReads: () => wikiReads };
}

describe("the command menu", () => {
  test("closed, it is not on the page and reads no list of its own; the same keys open and close it", async () => {
    const { wikiReads } = await openTasks();
    expect(field()).toBeNull();
    const before = wikiReads();
    await press("k");
    await settle(4);
    expect(field()).toBeTruthy();
    expect(wikiReads()).toBe(before + 1);
    await press("k");
    await settle(2);
    expect(field()).toBeNull();
  });

  test("opened again, it starts from an empty search with the first row chosen", async () => {
    await openTasks();
    await press("k");
    await settle(4);
    const whole = options().length;
    await act(async () => fireEvent.change(field() as HTMLElement, { target: { value: "agenda" } }));
    expect(options().length).toBeLessThan(whole);
    await press("Escape", field() as HTMLElement);
    await settle(2);
    expect(field()).toBeNull();
    await press("k");
    await settle(4);
    expect((field() as HTMLInputElement).value).toBe("");
    expect(options().length).toBe(whole);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
  });

  test("the focus goes into its field, from wherever it was", async () => {
    await openTasks();
    const search = screen().getByRole("searchbox", { name: "Buscar tarefas" });
    search.focus();
    await press("k", search);
    await settle(4);
    expect(document.activeElement === field()).toBe(true);
  });

  test("a new channel's dialog opens from it, though the palette is gone by then", async () => {
    await openTasks();
    await press("k");
    await settle(4);
    await act(async () => fireEvent.change(field() as HTMLElement, { target: { value: "novo canal" } }));
    await press("Enter", field() as HTMLElement);
    await settle(4);
    expect(field()).toBeNull();
    expect(screen().getByRole("dialog")).toBeTruthy();
  });

  test("an arrow draws the row it leaves and the one it reaches; a word typed after an agent's name finds its options", async () => {
    const api = createFakeApi(seedState());
    const { container } = await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(6);
    await press("k");
    await settle(4);
    const chosen = () => options().findIndex((o) => o.getAttribute("aria-selected") === "true");
    expect(options().length).toBeGreaterThan(10);
    const draws = countDraws(container);
    await press("ArrowDown", field() as HTMLElement);
    expect([chosen(), draws.of("PaletteRow")]).toEqual([1, 2]);
    // Options of agents, made only now.
    expect(options().some((o) => o.textContent?.includes("Ada ·"))).toBe(false);
    await act(async () => fireEvent.change(field() as HTMLElement, { target: { value: "ada memória" } }));
    expect(options().some((o) => o.textContent?.includes("Ada ·"))).toBe(true);
    await act(async () => fireEvent.change(field() as HTMLElement, { target: { value: "" } }));
    expect(options().some((o) => o.textContent?.includes("Ada ·"))).toBe(false);
  });
});
