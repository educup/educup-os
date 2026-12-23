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
  const rect = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.matches('.sidebar__item[data-status="active"]')) return new DOMRect(0, 900, 300, 32);
    return this.matches(".sidebar__scroll") ? new DOMRect(0, 0, 300, 700) : new DOMRect(0, 0, 0, 0);
  });
  undo.push(() => rect.mockRestore());
  // No frame is ever drawn: what is asked of one has not happened yet when the rows show.
  const frame = spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => 0);
  undo.push(() => frame.mockRestore());
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(10);
  const list = document.querySelector<HTMLElement>(".sidebar__scroll");
  expect(list?.querySelector(".sidebar__item[data-status='active']")).toBeTruthy();
  expect(list?.scrollTop).toBeGreaterThan(0);
});
