import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { agentAppRow, openAgentApp, renderApp, screen, settle } from "./render";

/* A personal workspace's agent page (ADR 0159 §3): a team's tabs and sections, what one person rarely needs under a fold. */

afterEach(() => cleanup());

const personal = () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};
const go = async (query = "", state = personal()) => {
  const r = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}${query}`, { api: createFakeApi(state) });
  await settle(8);
  return r;
};
const bar = () => screen().getByRole("tablist", { name: "Seções da Ada" });
const tabNames = () =>
  within(bar())
    .getAllByRole("tab")
    .map((t) => t.textContent?.replace(/\d+$/, ""));
const heading = (name: string | RegExp) => screen().queryByRole("heading", { name });

describe("a personal workspace's agent page", () => {
  test("the personal bar puts activity, files and usage within Advanced", async () => {
    await go("?tab=advanced");
    expect(tabNames()).toEqual([
      "Visão geral",
      "Instruções",
      "Skills",
      "Memória",
      "Aplicativos",
      "Configurações",
      "Avançado",
    ]);
    expect(within(bar()).getByRole("tab", { name: "Avançado" }).getAttribute("aria-selected")).toBe("true");
    const links = screen().getByRole("navigation", { name: "Atividade, arquivos e uso" });
    for (const name of ["Atividade", "Arquivos", "Uso"])
      expect(within(links).getByRole("button", { name })).toBeTruthy();
  });

  test("an address to a section shows that section, while teams still open settings for Advanced", async () => {
    await go("?tab=settings&sec=owner");
    expect(heading("Responsável")).not.toBeNull();
    expect(heading("Identidade e jeito")).toBeNull();
    cleanup();
    await go("?tab=advanced", seedState());
    expect(heading("Identidade e jeito")).not.toBeNull();
  });

  test("Apps shows its apps under their own words, then Approvals and the built-in tools on a row each", async () => {
    await go("?tab=access");
    expect(heading("Os seus apps")).not.toBeNull();
    expect(agentAppRow("Aprovações")).toBeTruthy();
    const dialog = await openAgentApp("Ferramentas nativas");
    expect(within(dialog).getByRole("radiogroup", { name: "Nível em Drive" })).toBeTruthy();
  });
});
