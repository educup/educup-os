import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import * as React from "react";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const START = Date.UTC(2026, 9, 1, 8, 0);
const at = (i: number) => new Date(START + i * 60_000).toISOString();
const ROW = 40;
const TALL = 500;

/** The "Novas" line's own height. */
const LINE = 42;
const follows = (line: Element | null, row: Element) =>
  Boolean(line && line.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The list with a layout: each row 40 px under the one before it, the "Novas" line between two of them. */
function layOut() {
  const list = (el: Element) => el.closest<HTMLElement>(".channel__messages");
  const rowsOf = (l: Element) => [...l.querySelectorAll(".ac-msg")];
  const topOf = (el: Element) => {
    const l = list(el) as HTMLElement;
    const row = el.matches(".ac-msg") ? el : el.nextElementSibling;
    const under = el.matches(".ac-msg") && follows(l.querySelector(".channel__unread"), el) ? LINE : 0;
    return rowsOf(l).indexOf(row as Element) * ROW + under - l.scrollTop;
  };
  const proto = HTMLElement.prototype;
  const own = ["offsetHeight", "clientHeight", "scrollHeight", "getBoundingClientRect", "scrollIntoView"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(proto, name)] as const,
  );
  const size = (name: string, get: (this: HTMLElement) => number) =>
    Object.defineProperty(proto, name, { configurable: true, get });
  size("offsetHeight", () => ROW);
  size("clientHeight", () => TALL);
  size("scrollHeight", function () {
    return this.matches(".channel__messages") ? rowsOf(this).length * ROW : TALL;
  });
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const top = this.matches(".channel__messages .ac-msg, .channel__unread") ? topOf(this) : 0;
    return { top, bottom: top + ROW, height: ROW, left: 0, right: 800, width: 800 } as DOMRect;
  };
  proto.scrollIntoView = function (this: HTMLElement) {
    const l = list(this);
    if (l && this.matches(".channel__unread")) l.scrollTop += topOf(this);
  };
  // Every landing held by hand (Safari): this DOM moves nothing by itself.
  const supports = spyOn(Object.getPrototypeOf(CSS) as typeof CSS, "supports").mockImplementation(
    (property: string) => property !== "overflow-anchor",
  );
  return () => {
    supports.mockRestore();
    for (const [name, was] of own) {
      if (was) Object.defineProperty(proto, name, was);
      else delete (proto as unknown as Record<string, unknown>)[name];
    }
  };
}

let undo: (() => void)[] = [];
let held: (() => void)[] = [];
beforeEach(() => {
  held = [];
  undo = [layOut()];
});
afterEach(() => {
  cleanup();
  for (const f of undo) f();
});

/** #general with 90 messages, the last `unread` of them new; what waits for a transition is held (`land`). */
async function open(unread: number) {
  const messages: Message[] = Array.from({ length: 90 }, (_, i) => ({
    id: `h-${i}`,
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person" as const, id: "u-joao" },
    body: `Mensagem ${i}`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: at(i),
  }));
  const state = seedState({ messages });
  const general = state.channels.find((c) => c.id === GENERAL_ID);
  if (general) Object.assign(general, { unreadCount: unread, lastReadAt: at(89 - unread) });
  const api = createFakeApi(state);
  const read = api.chat.messages;
  let answer = () => {};
  const asked = new Promise<void>((ok) => {
    answer = ok;
  });
  api.chat.messages = async (...args) => {
    await asked;
    return read(...args);
  };
  const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
  await settle(6);
  const transitions = spyOn(React, "startTransition").mockImplementation((run) => void held.push(run));
  undo.push(() => transitions.mockRestore());
  await act(async () => answer());
  await settle(6);
  const list = screen().getByRole("region", { name: "Mensagens" });
  const ids = () =>
    [...list.querySelectorAll<HTMLElement>(".ac-msg")].map((r) => Number(r.dataset.messageId?.slice(2)));
  const line = () => list.querySelector<HTMLElement>(".channel__unread") as HTMLElement;
  const land = async () => {
    await act(async () => {
      for (const run of held.splice(0)) run();
    });
    await settle(4);
  };
  /** Away to another channel before the others are in, which land there or never, and back. */
  const awayAndBack = async (lands: boolean) => {
    const rest = held.splice(0);
    transitions.mockRestore();
    const go = async (channelId: string) => {
      await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
      await settle(10);
    };
    await go(ENG_ID);
    await act(async () => {
      if (lands) for (const run of rest) run();
    });
    // The browser puts a hidden list at its top.
    list.scrollTop = 0;
    await go(GENERAL_ID);
  };
  return { list, ids, line, land, awayAndBack };
}

describe("a channel opened at its first unread message", () => {
  test("draws the rows around the line first, the line at the top; the others land above and below, the line still", async () => {
    const { ids, line, land } = await open(60);
    // h-30 is the first unread: a few above it, and enough under it to fill the screen.
    expect(ids()).toEqual(Array.from({ length: 24 }, (_, i) => 26 + i));
    expect(line().nextElementSibling?.getAttribute("data-message-id")).toBe("h-30");
    expect(line().getBoundingClientRect().top).toBe(0);
    await land();
    expect(ids()).toEqual(Array.from({ length: 90 }, (_, i) => i));
    expect(line().getBoundingClientRect().top).toBe(0);
  });

  test("with every message unread, the line over the first of them doesn't count as rows that landed above", async () => {
    const { list, ids, line, land } = await open(90);
    expect(line().nextElementSibling?.getAttribute("data-message-id")).toBe("h-0");
    const stood = list.scrollTop;
    await land();
    expect(ids()).toHaveLength(90);
    expect(list.scrollTop).toBe(stood);
  });

  test("whoever scrolls down before the others come gets them at once: the last row drawn is not the end", async () => {
    const { list, ids, line } = await open(60);
    await act(async () => fireEvent.wheel(list, { deltaY: 60 }));
    await settle(2);
    expect(ids().at(-1)).toBe(89);
    expect(ids()).toHaveLength(90);
    expect(line().getBoundingClientRect().top).toBe(0);
  });

  test("a finger on the list itself brings them too, before it reaches the last row drawn", async () => {
    const { list, ids, line } = await open(60);
    await act(async () => {
      fireEvent.pointerDown(list);
      fireEvent.touchMove(list);
    });
    await settle(2);
    expect(ids()).toHaveLength(90);
    expect(line().getBoundingClientRect().top).toBe(0);
  });

  test.each([
    ["land while it is hidden", true],
    ["had not been asked for", false],
  ])("left before the others are in, it comes back at the line: they %s", async (_, lands) => {
    const { ids, line, awayAndBack } = await open(60);
    await awayAndBack(lands);
    expect(ids()).toHaveLength(90);
    expect(line().nextElementSibling?.getAttribute("data-message-id")).toBe("h-30");
    expect(line().getBoundingClientRect().top).toBe(0);
  });

  test("with the first unread on the last screen it opens at its end, drawing only its last rows first", async () => {
    const { list, ids, line } = await open(3);
    expect(ids()).toEqual(Array.from({ length: 20 }, (_, i) => 70 + i));
    expect(line().nextElementSibling?.getAttribute("data-message-id")).toBe("h-87");
    expect(list.scrollTop).toBe(20 * ROW);
  });
});
