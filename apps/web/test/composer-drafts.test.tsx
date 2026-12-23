import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// What I type and don't send stays in this browser: switching conversations or reloading keeps it.

const BOOK = "agentes.drafts.u-walter";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const box = (name: string) => screen().getByRole("combobox", { name }) as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

test("a text left in a channel's composer is there again after a reload, and only in that channel", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  await type(box("Mensagem para #eng"), "metade de uma ideia");
  await wait(500);
  expect(JSON.parse(localStorage.getItem(BOOK) ?? "{}")[`channel:${ENG_ID}`]?.text).toBe("metade de uma ideia");
  cleanup();

  // "Reload": the app starts again with the same browser storage.
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  expect(box("Mensagem para #eng").value).toBe("metade de uma ideia");
  cleanup();

  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  expect(box("Mensagem para #general").value).toBe("");
});

test("leaving the conversation right after typing still keeps the text", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  await type(box("Mensagem para #eng"), "rápido");
  cleanup();
  expect(JSON.parse(localStorage.getItem(BOOK) ?? "{}")[`channel:${ENG_ID}`]?.text).toBe("rápido");
});

test("sending clears the saved text", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  const el = box("Mensagem para #eng");
  await type(el, "vai agora");
  await wait(500);
  await act(async () => fireEvent.keyDown(el, { key: "Enter" }));
  await settle(4);
  expect(state.calls.some((c) => c.method === "chat.post")).toBe(true);
  await wait(500);
  expect(localStorage.getItem(BOOK)).toBeNull();
});

test("the same conversation in two tabs: words sent from the other leave this box, and what I type here stays", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  const name = `channel:${ENG_ID}`;
  /** The other tab writes its book down: this one hears it, as browsers tell every tab but the one that wrote. */
  const other = (text: string) =>
    act(async () => {
      const oldValue = localStorage.getItem(BOOK);
      const newValue = text ? JSON.stringify({ [name]: { text, at: Date.now() } }) : null;
      if (newValue) localStorage.setItem(BOOK, newValue);
      else localStorage.removeItem(BOOK);
      window.dispatchEvent(new StorageEvent("storage", { key: BOOK, oldValue, newValue, storageArea: localStorage }));
    });
  const el = box("Mensagem para #eng");
  await other("bom dia");
  expect(el.value).toBe("bom dia");
  // Sent there.
  await other("");
  expect(el.value).toBe("");
  // Mine, typed here meanwhile, is nobody else's to take.
  await other("bom");
  await type(el, "bom, e mais isto");
  await other("");
  expect(el.value).toBe("bom, e mais isto");
  await wait(500);
  expect(JSON.parse(localStorage.getItem(BOOK) ?? "{}")[name]?.text).toBe("bom, e mais isto");
});

test("a message a closed tab left waiting shows in its conversation and goes as this one's connection opens, once", async () => {
  const state = seedState();
  const message = {
    id: "local-left-1",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "ficou na aba que fechou",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {},
    clientId: "left-1",
    local: "pending",
    createdAt: new Date().toISOString(),
  };
  localStorage.setItem("agentes.outbox.gone", JSON.stringify([{ orgId: ORG_ID, message, going: true }]));
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), reload: true });
  await settle(8);
  const posted = () => state.calls.filter((c) => c.method === "chat.post").length;
  expect(document.body.textContent).toContain("ficou na aba que fechou");
  expect(posted()).toBe(0);
  await act(async () => r.sockets.last().open());
  await settle(6);
  expect(posted()).toBe(1);
  expect(Object.keys(localStorage).filter((k) => k.startsWith("agentes.outbox."))).toEqual([]);

  // Another tab closes while this one is open: taken in when this one is looked at, and sent with no wait.
  const second = { ...message, id: "local-left-2", clientId: "left-2", body: "outra que fechou" };
  localStorage.setItem("agentes.outbox.gone2", JSON.stringify([{ orgId: ORG_ID, message: second }]));
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await settle(6);
  expect(posted()).toBe(2);
});
