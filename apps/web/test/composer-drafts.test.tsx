import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError, SEND_ANSWER_MS } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { queryVisible } from "@/lib/activity-dom";
import { reloadWouldCut } from "@/lib/app-version";
import { objectUrls } from "@/lib/object-urls";
import { storage } from "@/lib/storage";
import { createFakeApi, ENG_ID, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { fakeThumbnails, pngHeader } from "./fakes/draft-thumbnails";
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

/** Picks files in the open conversation's composer, as its paper clip does. */
const attach = async (...files: File[]) => {
  const input = document.querySelector('.channel__composer input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => fireEvent.change(input));
  await settle(4);
};
const card = () => document.querySelector<HTMLElement>(".ac-composer__file");
const kept = () => JSON.parse(localStorage.getItem(BOOK) ?? "{}")[`channel:${ENG_ID}`];
/** The app started again with the same browser storage, and the same server. */
const reloaded = async (api: ApiClient, id = ENG_ID) => {
  cleanup();
  await renderApp(`/org/${ORG_ID}/c/${id}`, { api, reload: true });
  await settle(8);
};
const notes = () => new File(["oi"], "notas.txt", { type: "text/plain" });

test("a file attached and not sent is there again after a reload, with the text, and goes with the message", async () => {
  const restore = fakeThumbnails();
  const realCreate = objectUrls.create;
  objectUrls.create = () => "blob:local-1";
  try {
    const state = seedState();
    const api = createFakeApi(state);
    await reloaded(api);
    await type(box("Mensagem para #eng"), "olha esse print");
    await attach(pngHeader(2048, 1024, "print.png"));
    expect(kept().files).toEqual([{ id: expect.any(String), name: "print.png", size: 24 }]);
    await reloaded(api);
    expect(box("Mensagem para #eng").value).toBe("olha esse print");
    expect(card()?.dataset.status).toBe("done");
    expect(card()?.textContent).toContain("print.png");
    expect(card()?.querySelector("img")?.getAttribute("src")).toBe("blob:local-1");
    // Already in the Drive: nothing is uploaded again.
    expect(state.calls.filter((c) => c.method === "artifacts.upload")).toHaveLength(1);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar" })));
    await settle(4);
    const post = state.calls.find((c) => c.method === "chat.post")?.args[2] as { attachments?: string[] };
    expect(post.attachments).toHaveLength(1);
    await wait(500);
    expect(localStorage.getItem(BOOK)).toBeNull();
  } finally {
    restore();
    objectUrls.create = realCreate;
  }
});

test("a kept file stays in its conversation, and one removed leaves the draft", async () => {
  const api = createFakeApi(seedState());
  await reloaded(api);
  await attach(notes());
  const { files, at } = kept();
  expect(files).toMatchObject([{ name: "notas.txt", size: 2 }]);
  await reloaded(api, GENERAL_ID);
  expect(card()).toBeNull();
  await reloaded(api);
  // Opening the conversation makes its draft no younger.
  expect(kept().at).toBe(at);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Remover notas.txt" })));
  expect(localStorage.getItem(BOOK)).toBeNull();
});

test("a kept file deleted or out of reach since doesn't come back, and leaves the draft", async () => {
  for (const status of [404, 403]) {
    localStorage.clear();
    const api = createFakeApi(seedState());
    await reloaded(api);
    await type(box("Mensagem para #eng"), "segue");
    await attach(notes());
    await wait(500);
    const { files, ...draft } = kept();
    expect(files).toHaveLength(1);
    const at = draft.at - 29 * 24 * 60 * 60 * 1000;
    localStorage.setItem(BOOK, JSON.stringify({ [`channel:${ENG_ID}`]: { ...draft, files, at } }));
    api.artifacts.get = () => Promise.reject(new ApiError(status, "gone", "Gone"));
    await reloaded(api);
    expect(card()).toBeNull();
    expect(box("Mensagem para #eng").value).toBe("segue");
    // Losing the file makes the draft no younger.
    expect(kept()).toEqual({ text: "segue", at });
  }
});

test("a kept file the server couldn't answer for stays in the draft, and is asked again from its card", async () => {
  const api = createFakeApi(seedState());
  await reloaded(api);
  await attach(notes());
  const { get } = api.artifacts;
  api.artifacts.get = () => Promise.reject(new Error("offline"));
  await reloaded(api);
  expect(card()?.dataset.status).toBe("failed");
  expect(kept().files).toHaveLength(1);
  api.artifacts.get = get;
  await act(async () => fireEvent.click(within(card() as HTMLElement).getByRole("button", { name: "Tentar de novo" })));
  await settle(4);
  expect(card()?.dataset.status).toBe("done");
});

test("a text sent while a kept file couldn't be asked for leaves the file in the box and the draft", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  await reloaded(api);
  await type(box("Mensagem para #eng"), "segue");
  await attach(notes());
  const { get } = api.artifacts;
  api.artifacts.get = () => Promise.reject(new Error("offline"));
  await reloaded(api);
  api.artifacts.get = get;
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar" })));
  await settle(4);
  expect(state.calls.find((c) => c.method === "chat.post")?.args[2]).toMatchObject({ body: "segue" });
  expect(card()?.dataset.status).toBe("failed");
  expect(kept().files).toHaveLength(1);
});

test("a kept file says it is loading, and with no answer in time offers Try again", async () => {
  const api = createFakeApi(seedState());
  await reloaded(api);
  await attach(notes());
  api.artifacts.get = () => new Promise(() => {});
  const realTimeout = globalThis.setTimeout;
  let late = () => {};
  globalThis.setTimeout = ((run: () => void, ms?: number) => {
    if (ms !== SEND_ANSWER_MS) return realTimeout(run, ms);
    late = run;
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    await reloaded(api);
    expect(card()?.textContent).toContain("Carregando…");
    await act(async () => late());
    await settle(2);
    expect(card()?.dataset.status).toBe("failed");
    expect(kept().files).toHaveLength(1);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
});

test("a file another tab sent or took out leaves this one's box, at once or as its conversation opens again", async () => {
  const api = createFakeApi(seedState());
  for (const seen of [true, false]) {
    cleanup();
    localStorage.clear();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    await attach(notes());
    const go = async (id: string) => {
      await act(async () => router.navigate({ to: `/org/${ORG_ID}/c/${id}` }));
      await settle(8);
    };
    if (!seen) await go(GENERAL_ID);
    localStorage.removeItem(BOOK);
    if (seen) await act(async () => window.dispatchEvent(new Event("storage")));
    else await go(ENG_ID);
    expect(box("Mensagem para #eng")).toBeTruthy();
    expect(queryVisible(".ac-composer__file") === null).toBe(true);
  }
});

test("where the browser stores nothing, a file stays in its box and holds the tab on its version", async () => {
  const api = createFakeApi(seedState());
  await reloaded(api);
  await attach(notes());
  expect(reloadWouldCut()).toBe(false);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Remover notas.txt" })));
  const realSet = storage.set;
  storage.set = () => {};
  try {
    await attach(notes());
    await act(async () => window.dispatchEvent(new Event("storage")));
    expect(card()?.dataset.status).toBe("done");
    expect(reloadWouldCut()).toBe(true);
  } finally {
    storage.set = realSet;
  }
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
