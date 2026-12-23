import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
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
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(10);
  const list = document.querySelector<HTMLElement>(".sidebar__scroll");
  expect(list?.querySelector(".sidebar__item[data-status='active']")).toBeTruthy();
  expect(list?.scrollTop).toBeGreaterThan(0);
});
