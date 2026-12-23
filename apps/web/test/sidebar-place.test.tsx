import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

const undo: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const back of undo.splice(0)) back();
  localStorage.clear();
});

test("the list comes in already at the open conversation, not a frame later", async () => {
  // The open channel's row far below the list's 700px, as in a workspace of many channels.
  const size = (name: "offsetTop" | "clientHeight", of: (el: HTMLElement) => number) => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get(this: HTMLElement) {
        return of(this);
      },
    });
    undo.push(() => {
      if (was) Object.defineProperty(HTMLElement.prototype, name, was);
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    });
  };
  size("offsetTop", (el) => (el.matches('.sidebar__item[data-status="active"]') ? 900 : 0));
  size("clientHeight", (el) => (el.matches(".sidebar__scroll") ? 700 : 0));
  // No frame is ever drawn: what is asked of one has not happened yet when the rows show.
  const frame = spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => 0);
  undo.push(() => frame.mockRestore());
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, {
    api: createFakeApi(seedState()),
    scrollRestoration: true,
  });
  await settle(10);
  const list = document.querySelector<HTMLElement>(".sidebar__scroll");
  expect(list?.querySelector(".sidebar__item[data-status='active']")).toBeTruthy();
  expect(list?.scrollTop).toBeGreaterThan(0);
});

/** The app at a channel, with the router keeping the pages' scroll as it does in `main.tsx`; the list, scrolled down. */
async function scrolledDown() {
  const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, {
    api: createFakeApi(seedState()),
    scrollRestoration: true,
  });
  await settle(10);
  const list = document.querySelector<HTMLElement>(".sidebar__scroll");
  if (!list) throw new Error("no list");
  // The list goes to the open page's row on a frame: none is drawn, so all that moves it here is the test and the router.
  const frame = spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => 0);
  undo.push(() => frame.mockRestore());
  list.scrollTop = 527;
  fireEvent.scroll(list);
  return { router, list };
}

for (const [how, leave] of [
  ["a link", (r) => r.navigate({ to: "/org/$orgId/drive", params: { orgId: ORG_ID } })],
  ["back", async (r) => r.history.back()],
] as [string, (router: Awaited<ReturnType<typeof renderApp>>["router"]) => Promise<void>][])
  test(`where the list goes as a page changes is where it stays once the page is drawn (${how})`, async () => {
    const { router, list } = await scrolledDown();
    if (how === "back") {
      await act(() => router.navigate({ to: "/org/$orgId/drive", params: { orgId: ORG_ID } }));
      await settle(6);
      list.scrollTop = 527;
      fireEvent.scroll(list);
    }
    let rendered = 0;
    router.subscribe("onRendered", () => rendered++);
    // Moved between the change and the page's drawing: to the open page's row (`place`), or by the person.
    router.subscribe("onBeforeLoad", () => queueMicrotask(() => (list.scrollTop = 40)));
    await act(() => leave(router));
    await settle(8);
    expect(rendered).toBeGreaterThan(0);
    expect(list.scrollTop).toBe(40);
  });
