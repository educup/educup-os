import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConversationLoadingShell } from "@/components/ConversationPool";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { layOutRows } from "./fake-layout";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const history = (count: number): Message[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `h-${i}`,
    channelId: GENERAL_ID,
    threadId: null,
    author: { type: "person" as const, id: "u-walter" },
    body: `Mensagem antiga ${i}`,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(Date.UTC(2026, 9, 1, 8, 0) + i * 60_000).toISOString(),
  }));

/** #general opened with a long history, and its list; `go` leaves for another conversation or comes back. */
async function open(messages = 60) {
  const state = seedState();
  state.messages = [...history(messages), ...state.messages];
  const app = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(20);
  const list = screen().getByRole("region", { name: "Mensagens" });
  Object.defineProperty(list, "clientHeight", { value: 600, configurable: true });
  Object.defineProperty(list, "scrollHeight", { value: 6000, configurable: true });
  const go = async (channelId: string) => {
    await act(() => app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
    await settle(10);
  };
  /** Up by hand, to `top`. */
  const scrollUp = async (top: number) => {
    await act(async () => {
      fireEvent.wheel(list, { deltaY: -60 });
      fireEvent.scroll(list, { target: { scrollTop: top } });
    });
    await settle(4);
  };
  /** Away and back, the browser having put the hidden list at its top. */
  const awayAndBack = async () => {
    await go(ENG_ID);
    list.scrollTop = 0;
    await go(GENERAL_ID);
    return list.scrollTop;
  };
  return { ...app, list, go, scrollUp, awayAndBack };
}

describe("a conversation left scrolled up comes back where it was", () => {
  test("after a scroll, and hiding it reads no position: that would lay out the page that takes its place", async () => {
    const { list, scrollUp, awayAndBack } = await open();
    await scrollUp(2400);
    await scrollUp(2345);
    const proto = Object.getPrototypeOf(list) as HTMLElement;
    let owner: object | null = proto;
    while (owner && !Object.getOwnPropertyDescriptor(owner, "scrollTop")) owner = Object.getPrototypeOf(owner);
    const own = Object.getOwnPropertyDescriptor(owner as object, "scrollTop") as PropertyDescriptor;
    let hidden = false;
    let reads = 0;
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get() {
        if (!hidden) reads += 1;
        return own.get?.call(this);
      },
      set(value) {
        hidden = true;
        own.set?.call(this, value);
      },
    });
    expect(await awayAndBack()).toBe(2345);
    expect(reads).toBe(0);
  });

  test("moved by the app with no scroll event yet (a jump to a message)", async () => {
    const { list, scrollUp, awayAndBack } = await open();
    await scrollUp(2400);
    // The browser tells of it a frame later: here, never.
    const into = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {
      list.scrollTop = 1111;
    });
    const frames = spyOn(globalThis, "requestAnimationFrame").mockImplementation(() => 0);
    try {
      const { highlightMessage } = await import("@/pages/ChannelPage");
      highlightMessage(list, "h-30");
      expect(await awayAndBack()).toBe(1111);
    } finally {
      into.mockRestore();
      frames.mockRestore();
    }
  });

  test("only the page on screen is marked so, for the styles: the one left loses it, and has it again on coming back", async () => {
    const { list, go } = await open(3);
    const page = list.closest<HTMLElement>(".shell__main") as HTMLElement;
    const marked = () => [...document.querySelectorAll<HTMLElement>(".shell__main[data-shown]")];
    expect(marked()).toEqual([page]);
    await go(ENG_ID);
    expect(marked()).toHaveLength(1);
    expect(marked()[0]).not.toBe(page);
    await go(GENERAL_ID);
    expect(marked()).toEqual([page]);
  });

  test("a conversation still loading is marked as the page on screen too", () => {
    const loading = render(<ConversationLoadingShell />);
    expect(loading.container.querySelector(".shell__main[data-shown] > .channel__header")).toBeTruthy();
    loading.unmount();
  });

  test("Safari: moved by an older page that landed above", async () => {
    const supports = spyOn(Object.getPrototypeOf(CSS) as typeof CSS, "supports").mockImplementation(
      (property: string) => property !== "overflow-anchor",
    );
    const ownLayout = layOutRows();
    try {
      const { list, scrollUp, awayAndBack } = await open(180);
      await scrollUp(400);
      await settle(20);
      expect(list.querySelector('[data-message-id="h-40"]')).not.toBeNull();
      const landed = list.scrollTop;
      expect(landed).toBeGreaterThan(400);
      expect(await awayAndBack()).toBe(landed);
    } finally {
      supports.mockRestore();
      ownLayout();
    }
  });
});
