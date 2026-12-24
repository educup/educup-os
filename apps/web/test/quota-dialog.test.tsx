import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakeExternalAgentsOf, fakeIntegrationAppsOf, ORG_ID, seedState } from "./fake-api";
import { fakeMeters } from "./fakes/integration-apps";
import { renderApp, screen, settle } from "./render";

/** "Limites de uso" and "Zerar cota" of an integration app and an external agent (ADR 0281 and 0251 addenda). */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const openMenu = async (label: string) => {
  const more = within(document.querySelector(".settings__body") as HTMLElement).getByRole("button", { name: label });
  await act(async () => {
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.keyUp(more, { key: "Enter" });
  });
  await settle(2);
};
const resetsAt = () => new Date(Date.now() + 3 * 3600_000).toISOString();

describe("an integration app's usage limits", () => {
  test("shows each limit with its use and reset, and resets it after asking", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const { app } = await api.integrationApps.create(ORG_ID, { name: "Bot de suporte", channels: [] });
    const fake = fakeIntegrationAppsOf.get(api);
    fake?.quotas.set(app.id, fakeMeters({ requests: [120, 1_000], posts: [30, 200] }, { resetsAt: resetsAt() }));
    await renderApp(`/org/${ORG_ID}/settings/integrations`, { api });
    await settle(6);
    await openMenu("Ações de Bot de suporte");
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Limites de uso" }));
    const panel = screen().getByRole("dialog", { name: "Limites de uso de Bot de suporte" });
    const meters = within(panel).getAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-label"))).toEqual([
      "Requisições por minuto",
      "Requisições a cada 10 minutos",
      "Mensagens por minuto",
      "Mensagens a cada 10 minutos",
    ]);
    expect(meters[1]?.getAttribute("aria-valuenow")).toBe("10000");
    const day = panel.querySelector('.quota-meter[data-limited="true"]') as HTMLElement;
    expect(day.textContent).toContain("1.000 de 1.000");
    expect(day.textContent).toMatch(/Limite atingido · Renova às \d/);
    expect(panel.textContent).toContain("Nada usado nesta janela");

    const resets = () => state.calls.filter((c) => c.method === "integrationApps.resetQuota").length;
    await click(within(panel).getByRole("button", { name: "Zerar cota" }));
    const ask = screen().getByRole("dialog", { name: "Zerar a cota de Bot de suporte?" });
    expect(resets()).toBe(0);
    await click(within(ask).getByRole("button", { name: "Cancelar" }));
    expect(resets()).toBe(0);
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Zerar cota" }));
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Zerar cota" }));
    expect(resets()).toBe(1);
    const after = screen().getByRole("dialog", { name: "Limites de uso de Bot de suporte" });
    expect(after.querySelector('.quota-meter[data-limited="true"]')).toBeNull();
    expect(document.body.textContent).toContain("Cota de Bot de suporte zerada");
  });
});

describe("an external agent's usage limits", () => {
  test("one section for the agent and one per connection made as it", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const made = await api.externalAgents.create(ORG_ID, { name: "Nicole", handle: "nicole" });
    const fake = fakeExternalAgentsOf.get(api);
    const agent = fake?.agents.find((a) => a.agent.id === made.externalAgent.agent.id);
    agent?.connections.push({ id: "g1", name: "ChatGPT", brand: null, connectedBy: "u1", lastUsedAt: null });
    await renderApp(`/org/${ORG_ID}/settings/external`, { api });
    await settle(6);
    await openMenu("Ações de Nicole");
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Limites de uso" }));
    const panel = screen().getByRole("dialog", { name: "Limites de uso de Nicole" });
    expect(within(panel).getByRole("region", { name: "O próprio token e as mensagens" })).toBeTruthy();
    const connection = within(panel).getByRole("region", { name: "Conectado como ele: ChatGPT" });
    expect(within(connection).getAllByRole("meter")).toHaveLength(2);
    expect(state.calls.some((c) => c.method === "externalAgents.quota")).toBe(true);
  });
});
