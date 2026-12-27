import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID } from "./fake-api";
import { fakeConfiguration } from "./fakes/configuration";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());
const click = async (element: Element) => {
  await act(async () => fireEvent.click(element));
  await settle(3);
};
const dialog = () => within(screen().getByRole("dialog"));
const press = async (name: string | RegExp) => click(await dialog().findByRole("button", { name }));
async function start(lang: "en" | "es") {
  const api = createFakeApi();
  const fake = fakeConfiguration(ADA_ID);
  api.configuration = fake.configuration;
  const r = await renderApp("/org/" + ORG_ID + "/skills", { api });
  await showIn(r.services, lang);
  expect(fake.calls.length).toBe(0);
  await click(
    await screen().findByRole("button", { name: lang === "en" ? "Configuration sources" : "Fuentes de configuración" }),
  );
  await screen().findByRole("dialog");
  await press(/Editorial/);
  return fake.calls;
}
test("owners compare the proposed and active versions before approving the exact digest", async () => {
  const calls = await start("en");
  await press(/Review changes/);
  await click((await dialog().findAllByRole("button", { name: /careers/ }))[0] as HTMLElement);
  expect(await dialog().findByText("Start with a question.")).toBeTruthy();
  expect(await dialog().findByText("Start with an example.")).toBeTruthy();
  expect(calls.every((c) => c.method === "GET")).toBe(true);
  await press("Back");
  await press("Approve plan");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
  await press("Confirm");
  expect(calls.find((c) => c.segments.at(-1) === "review")?.body).toEqual({
    planId: "weekly",
    manifestDigest: "sha256:" + "d".repeat(64),
  });
});
test("access stays off until saved, and credential display ends on Done", async () => {
  const calls = await start("es");
  await press("Agentes");
  await press(/Ada/);
  await click(await dialog().findByRole("checkbox", { name: "Instrucciones" }));
  expect(calls.some((c) => c.method === "PUT")).toBe(false);
  await press("Guardar cambios");
  expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
    baseRevision: 2,
    preferences: { inherit: ["instructions"], overrides: {} },
  });
  await press("Ajustes");
  await press("Crear credencial");
  await press("Crear credencial");
  expect(await dialog().findByText("one-time-example")).toBeTruthy();
  await press("Listo");
  expect(dialog().queryByText("one-time-example")).toBeNull();
  expect(calls.filter((c) => c.segments.at(-1) === "credentials")).toHaveLength(1);
});
