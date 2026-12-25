import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* Help's ways to reach us and the docs in Go to, for "ajuda", "suporte", "contato"… (this fork's sidebar has no Help
   menu: they are in the person's). */

let restoreOpen: (() => void) | null = null;
afterEach(() => {
  cleanup();
  restoreOpen?.();
  restoreOpen = null;
});

const SUPPORT = { feedback: true, supportChat: { url: "https://chat.example.com", websiteToken: "t" } };
const go = async (state = seedState({ authConfig: SUPPORT })) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  return r;
};
describe("Help in Go to", () => {
  const search = async (palette: HTMLElement, value: string) => {
    await act(async () => fireEvent.change(palette, { target: { value } }));
    await settle(2);
    const list = screen().getByRole("listbox", { name: "Resultados" });
    return [...list.querySelectorAll(".ac-menu__heading")].map((el) => el.textContent);
  };

  test("not on the open palette; typing ajuda, suporte or contato finds the Help group", async () => {
    await go();
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    await settle(4);
    const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    const list = screen().getByRole("listbox", { name: "Resultados" });
    expect([...list.querySelectorAll(".ac-menu__heading")].map((el) => el.textContent)).not.toContain("Ajuda");
    for (const word of ["ajuda", "suporte", "contato"]) {
      expect({ word, help: (await search(palette, word)).includes("Ajuda") }).toEqual({ word, help: true });
    }
    const options = within(screen().getByRole("listbox", { name: "Resultados" })).getAllByRole("option");
    const help = options.filter((o) =>
      ["Fale conosco", "Central de ajuda", "Enviar feedback", "Novidades"].some((l) => o.textContent?.includes(l)),
    );
    expect(help).toHaveLength(4);
  });

  test("Fale conosco there opens the chat's panel", async () => {
    const r = await go();
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    await settle(4);
    const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    await act(async () => fireEvent.change(palette, { target: { value: "fale conosco" } }));
    await settle(2);
    const option = within(screen().getByRole("listbox", { name: "Resultados" }))
      .getAllByRole("option")
      .find((o) => o.textContent?.includes("Fale conosco")) as HTMLElement;
    await act(async () => fireEvent.click(option));
    await settle(6);
    expect(r.router.state.location.search).toMatchObject({ support: "chat" });
  });
});
