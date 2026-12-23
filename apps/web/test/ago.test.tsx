import { afterEach, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

const { act, cleanup, waitFor } = await import("@testing-library/react");
const { createFakeApi, ENG_ID, ORG_ID, seedState } = await import("./fake-api");
const { renderApp, screen, settle } = await import("./render");

afterEach(() => {
  cleanup();
  setSystemTime();
  Reflect.deleteProperty(document, "hidden");
});

/** The page is left for `ms` and looked at again, with nothing new in it. */
async function away(ms: number) {
  const hide = async (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };
  await hide(true);
  setSystemTime(new Date(Date.now() + ms));
  await hide(false);
}

test("a file's card says how long ago it changed as time goes by, though nothing else in it does", async () => {
  const api = createFakeApi(seedState());
  const file = await api.artifacts.upload(ORG_ID, new File(["oi"], "ata.txt", { type: "text/plain" }));
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  const when = () =>
    screen().getByRole("button", { name: "ata.txt" }).closest(".drive-card")?.querySelector("time")?.textContent;
  await waitFor(() => expect(when()).toBeTruthy());
  const first = when();
  await away(5 * 60_000 + Date.parse(file.updatedAt) - Date.now() + 1000);
  await waitFor(() => expect(when()).toContain("5"));
  expect(when()).not.toBe(first);
});

test("a conversation left open past midnight calls yesterday what was today", async () => {
  // The day of the sample conversation, in the evening.
  setSystemTime(new Date("2026-10-14T21:00:00"));
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(6);
  const days = () => [...document.querySelectorAll(".channel__col .ac-divider")].map((d) => d.textContent?.trim());
  expect(days().at(-1)).toBe("Hoje");
  await away(12 * 3600_000);
  await waitFor(() => expect(days().at(-1)).toBe("Ontem"));
});
