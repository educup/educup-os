import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Channel, keys, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { aheadPane, KEYS_REST_MS, REST_MS } from "@/lib/ahead";
import { ADA_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const connection = Object.getOwnPropertyDescriptor(navigator, "connection");
afterEach(() => {
  cleanup();
  aheadPane.drop();
  if (connection) Object.defineProperty(navigator, "connection", connection);
  else Reflect.deleteProperty(navigator, "connection");
});

/** Longer than what is on screen waits to be said (`queueMessageAck`). */
const SAID_AFTER_MS = 1300;

const said = (id: string, minute: number): Message => ({
  id,
  channelId: GENERAL_ID,
  threadId: null,
  author: { type: "agent", id: ADA_ID },
  body: `Mensagem ${id}`,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: new Date(Date.UTC(2026, 9, 1, 8, minute)).toISOString(),
});

/** The tasks on screen, #general never opened, two unread there. */
async function away() {
  const state = seedState();
  state.messages = [said("a", 0), said("b", 1), said("c", 2)];
  const general = state.channels.find((c) => c.id === GENERAL_ID) as Channel;
  general.unreadCount = 2;
  const api = createFakeApi(state);
  const asked: string[] = [];
  const told: string[] = [];
  const { messages } = api.chat;
  api.chat.messages = (orgId, channelId, options) => {
    asked.push(channelId);
    return messages(orgId, channelId, options);
  };
  // Whatever says that a message got here or was read, by any of its routes.
  for (const group of [api.chat, api.dms, api.messageHistory] as unknown as Record<string, unknown>[])
    for (const [name, call] of Object.entries(group))
      if (/read|ack|seen|exposure|join/i.test(name) && typeof call === "function")
        group[name] = (...args: unknown[]) => {
          told.push(name);
          return call.apply(group, args);
        };
  const app = await renderApp(`/org/${ORG_ID}/issues`, { api });
  await settle(6);
  // The warm-up of the last chats is another's matter (`usePrefetchRecent`).
  app.services.queryClient.removeQueries({ queryKey: keys.messages(ORG_ID, GENERAL_ID) });
  asked.length = 0;
  told.length = 0;
  const link = () =>
    within(screen().getByRole("navigation", { name: "Navegação do workspace" })).getByRole("link", { name: /general/ });
  return { ...app, state, asked, told, link };
}
const rows = () => [...document.querySelectorAll<HTMLElement>("article[data-message-id]")];
const rest = async (el: Element, ms = REST_MS) => {
  await act(async () => fireEvent.pointerOver(el, { pointerType: "mouse" }));
  await act(() => Bun.sleep(ms + 20));
  await settle(6);
};

describe("a conversation is drawn before its press", () => {
  test("out of sight and without a word to anyone; the press shows that very drawing, and only then it is read", async () => {
    const { asked, told, link } = await away();
    await rest(link());
    expect(asked).toEqual([GENERAL_ID]);
    const drawn = rows();
    expect(drawn.map((row) => row.dataset.messageId)).toEqual(["a", "b", "c"]);
    // Nor for a screen reader or the keys: hidden, not only unseen.
    expect(drawn[0]?.closest<HTMLElement>("main")?.style.display).toBe("none");
    await act(() => Bun.sleep(SAID_AFTER_MS));
    expect(told).toEqual([]);
    await act(async () => fireEvent.pointerDown(link(), { pointerType: "mouse", button: 0 }));
    await act(async () => fireEvent.click(link()));
    await settle(6);
    expect(rows()).toEqual(drawn);
    expect(drawn[0]?.closest<HTMLElement>("main")?.style.display).not.toBe("none");
    await act(() => Bun.sleep(SAID_AFTER_MS));
    expect(told).toContain("markRead");
    expect(told).toContain("acknowledge");
    expect(asked).toEqual([GENERAL_ID]);
  }, 20_000);

  test("left for another place, it goes with nothing told of it", async () => {
    const { told, link } = await away();
    await rest(link());
    expect(rows()).toHaveLength(3);
    await act(async () => aheadPane.drop());
    await settle();
    expect(rows()).toHaveLength(0);
    await act(() => Bun.sleep(SAID_AFTER_MS));
    expect(told).toEqual([]);
  }, 20_000);

  test("with news there since, it is drawn anew as it opens", async () => {
    const { link, services } = await away();
    await rest(link());
    const [first] = rows();
    await act(async () => {
      services.queryClient.setQueryData<Message[]>(keys.messages(ORG_ID, GENERAL_ID), (list) => [
        ...(list ?? []),
        said("d", 3),
      ]);
      services.queryClient.setQueryData<Channel[]>(keys.channels(ORG_ID), (list) =>
        list?.map((c) => (c.id === GENERAL_ID ? { ...c, unreadCount: 3 } : c)),
      );
    });
    await act(async () => fireEvent.click(link()));
    await settle(6);
    expect(rows().map((row) => row.dataset.messageId)).toEqual(["a", "b", "c", "d"]);
    expect(rows()[0]).not.toBe(first);
  });
});

describe("what asks for it", () => {
  test("a finger's press, at once", async () => {
    const { asked, link } = await away();
    await act(async () => fireEvent.pointerOver(link(), { pointerType: "touch" }));
    await act(() => Bun.sleep(REST_MS + 20));
    expect(asked).toEqual([]);
    await act(async () => fireEvent.pointerDown(link(), { pointerType: "touch", button: 0 }));
    expect(asked).toEqual([GENERAL_ID]);
  });

  test("not a right click, nor a press that opens another tab", async () => {
    const { asked, link } = await away();
    await act(async () => fireEvent.pointerDown(link(), { pointerType: "mouse", button: 2 }));
    await act(async () => fireEvent.pointerDown(link(), { pointerType: "mouse", button: 0, ctrlKey: true }));
    expect(asked).toEqual([]);
  });

  test("not a rest on a connection that asks for thrift; a press as ever", async () => {
    for (const slow of [{ saveData: true, effectiveType: "4g" }, { effectiveType: "3g" }]) {
      Object.defineProperty(navigator, "connection", { value: slow, configurable: true });
      const { asked, link } = await away();
      await rest(link());
      expect(asked).toEqual([]);
      await act(async () => fireEvent.pointerDown(link(), { pointerType: "mouse", button: 0 }));
      expect(asked).toEqual([GENERAL_ID]);
      cleanup();
    }
  });

  test("the command menu's lit row, once a key or the pointer chose it", async () => {
    const { asked } = await away();
    await act(async () => fireEvent.keyDown(document.body, { key: "k", ctrlKey: true, metaKey: true }));
    await settle(6);
    const field = await screen().findByRole("combobox");
    await act(() => Bun.sleep(KEYS_REST_MS + 20));
    // Lit as it opened: nobody chose it.
    expect(asked).toEqual([]);
    await act(async () => fireEvent.change(field, { target: { value: "#general" } }));
    await act(() => Bun.sleep(KEYS_REST_MS + 20));
    await settle(3);
    expect(asked).toEqual([GENERAL_ID]);
  });
});

test("the pointer going down the sidebar and back up asks for no conversation", async () => {
  const { asked, state } = await away();
  const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
  const links = [...nav.querySelectorAll("a[href]")];
  expect(links.length).toBeGreaterThan(state.channels.filter((c) => c.isMember).length);
  await act(async () => {
    for (const link of [...links, ...links.toReversed()]) {
      fireEvent.pointerOver(link, { pointerType: "mouse" });
      await Bun.sleep(4);
    }
    fireEvent.pointerOut(links[0] as Element, { pointerType: "mouse", relatedTarget: null });
  });
  await act(() => Bun.sleep(REST_MS + 40));
  expect(asked).toEqual([]);
});
