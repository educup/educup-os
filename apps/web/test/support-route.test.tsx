import { afterEach, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, within } from "@testing-library/react";
import { createFakeApi, ORG_ID } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

// Keep the real route on its loading screen, as on a slow first visit.
const loading = new Promise<never>(() => {});
mock.module("@/components/support/SupportDesk", () => ({
  SupportDesk() {
    throw loading;
  },
}));

afterEach(() => cleanup());

test("the support tab has its localized title while the inbox loads and releases it on navigation", async () => {
  const { services, router } = await renderApp(`/org/${ORG_ID}/support`, { api: createFakeApi() });
  await showIn(services, "es");
  const main = within(await screen().findByRole("main"));
  expect(await main.findByRole("status", { name: "Cargando la lista" })).toBeTruthy();
  expect(document.title).toBe("Soporte · Acme");
  await showIn(services, "en");
  expect(document.title).toBe("Support · Acme");
  await act(() => router.navigate({ href: `/org/${ORG_ID}/home` }));
  await settle();
  expect(document.title).toBe("Home · Acme");
});
