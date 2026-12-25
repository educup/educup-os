import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError, cacheDeletedMessage, type Message } from "@agenteschat/client";
import { SEND_SERVER_TRIES } from "@agenteschat/client/lib/errors";
import { forgetReplyDrafts } from "@agenteschat/client/lib/reply-draft";
import { fakeMicrophone } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { forgetFileDrafts } from "@/hooks/useFileDraft";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, NOW, ORG_ID, seedState } from "./fake-api";
import { barsFromTheStart, renderApp, screen, settle } from "./render";

barsFromTheStart();

let restore = () => {};
afterEach(() => {
  cleanup();
  restore();
  restore = () => {};
  forgetReplyDrafts();
  forgetFileDrafts();
  localStorage.clear();
});

const URL = `/org/${ORG_ID}/c/${ENG_ID}`;
const click = (el: Element) => act(async () => fireEvent.click(el));
const esc = (el: Element) => act(async () => fireEvent.keyDown(el, { key: "Escape" }));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

const open = async (state = seedState(), api: ApiClient = createFakeApi(state)) => {
  const r = await renderApp(URL, { api });
  await settle(8);
  return { ...r, state, api };
};
const channel = () => document.querySelector(".channel__col") as HTMLElement;
const row = (id: string) => channel().querySelector(`[data-message-id="${id}"]`) as HTMLElement;
const box = () => screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
const bar = () => channel().querySelector(".composer-quote");
const panel = () => screen().queryByRole("complementary", { name: "Thread" });
const press = async (id: string, name: string) => {
  await click(within(row(id)).getByRole("button", { name }));
  await settle(3);
};
const sendIt = async (scope: HTMLElement = channel()) => {
  await click(within(scope).getByRole("button", { name: "Enviar" }));
  await settle(6);
};
const posts = (state: FakeState) =>
  state.calls.filter((c) => c.method === "chat.post").map((c) => c.args[2] as Record<string, unknown>);

/** Ada's own message in the seeded #eng, answering João's `m-1`. */
const ADA_MESSAGE = "m-2";
const withThread = () => {
  const state = seedState();
  state.messages.push({
    id: "t-1",
    channelId: ENG_ID,
    threadId: "m-1",
    author: { type: "person", id: "u-joao" },
    body: "e o refresh?",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
  } as Message);
  return state;
};

describe("Responder in the channel", () => {
  test("the bar names who, the box takes the focus, and the message goes to the timeline quoting the original", async () => {
    const { state, router } = await open();
    await press("m-1", "Responder");
    expect(panel()).toBeNull();
    expect(router.state.location.search).toEqual({});
    expect(bar()?.textContent).toContain("Respondendo a João");
    expect(document.activeElement).toBe(box());
    await type(box(), "vou olhar");
    await sendIt();
    expect(posts(state)).toHaveLength(1);
    expect(posts(state)[0]).toMatchObject({ body: "vou olhar", replyTo: "m-1" });
    expect(posts(state)[0]).not.toHaveProperty("threadId");
    expect(posts(state)[0]).not.toHaveProperty("openThread");
    expect(bar()).toBeNull();
    const mine = [...channel().querySelectorAll("article")].find((a) => a.textContent?.includes("vou olhar"));
    expect(within(mine as HTMLElement).getByRole("button", { name: /^Resposta a João: .*o login/ })).toBeTruthy();
    // The next message is a plain one.
    await type(box(), "outra coisa");
    await sendIt();
    expect(posts(state)[1]).not.toHaveProperty("replyTo");
  });

  test("Esc and × cancel it and keep the words", async () => {
    const { state } = await open();
    await press("m-1", "Responder");
    await type(box(), "rascunho");
    await esc(box());
    expect(bar()).toBeNull();
    expect(box().value).toBe("rascunho");
    await press("m-1", "Responder");
    await click(within(channel()).getByRole("button", { name: "Cancelar resposta" }));
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(box());
    await sendIt();
    expect(posts(state)[0]).not.toHaveProperty("replyTo");
  });

  test("a sticker and a voice note carry it", async () => {
    restore = fakeMicrophone();
    const state = seedState({ media: { voiceAvailable: true } });
    const api = createFakeApi(state);
    const takes: Parameters<ApiClient["voice"]["send"]>[2][] = [];
    api.voice.send = async (_org, _channel, input) => {
      takes.push(input);
      return { clipId: "clip-1" };
    };
    await open(state, api);
    await press("m-1", "Responder");
    await click(within(channel()).getByRole("button", { name: "Emojis, GIFs e figurinhas" }));
    await settle(3);
    const picker = screen().getByRole("dialog", { name: "Emojis, GIFs e figurinhas" });
    await act(async () => fireEvent.mouseDown(within(picker).getByRole("tab", { name: "Figurinhas" }), { button: 0 }));
    await settle(4);
    await click(within(picker).getByRole("button", { name: "Figurinha da Ada: comemorando" }));
    await settle(6);
    expect(posts(state)[0]).toMatchObject({ body: "", replyTo: "m-1", media: { kind: "sticker" } });
    expect(bar()).toBeNull();

    await press(ADA_MESSAGE, "Responder");
    await act(async () => {
      fireEvent.pointerDown(screen().getByRole("button", { name: "Gravar áudio" }), { button: 0 });
      fireEvent.pointerUp(window);
    });
    await act(() => Bun.sleep(800));
    await click(screen().getByRole("button", { name: "Enviar áudio" }));
    await settle(6);
    expect(takes[0]).toMatchObject({ replyTo: ADA_MESSAGE });
    expect(takes[0]?.threadId ?? null).toBeNull();
    expect(bar()).toBeNull();
  });

  test("a failed send tried again keeps what it answers", async () => {
    // The server's Retry-After of 0: its own tries go at once instead of over seconds.
    const failure = new ApiError(500, "internal_error", "Something went wrong on our side", undefined, 0);
    const { state } = await open(seedState({ failPosts: failure }));
    await press("m-1", "Responder");
    await type(box(), "vou olhar");
    await sendIt();
    await waitFor(() => expect(within(channel()).getByRole("button", { name: "Tentar de novo" })).toBeTruthy());
    state.failPosts = false;
    await click(within(channel()).getByRole("button", { name: "Tentar de novo" }));
    await settle(6);
    expect(posts(state)).toHaveLength(2 + SEND_SERVER_TRIES);
    for (const post of posts(state)) expect(post).toMatchObject({ body: "vou olhar", replyTo: "m-1" });
  });

  test("a refused text back in the box to edit brings back what it answers", async () => {
    await open(
      seedState({ failPosts: new ApiError(400, "message.too_long", "Too long", { length: 120_000, max: 100_000 }) }),
    );
    await press("m-1", "Responder");
    await type(box(), "longo demais");
    await sendIt();
    expect(bar()).toBeNull();
    await click(within(channel()).getByRole("button", { name: "Editar" }));
    await settle(2);
    expect(box().value).toBe("longo demais");
    expect(bar()?.textContent).toContain("Respondendo a João");
  });

  test("it waits with the draft while the person is elsewhere; an empty box lets go of it", async () => {
    const { router } = await open();
    const away = async () => {
      await act(() => router.navigate({ to: "/org/$orgId/notifications", params: { orgId: ORG_ID } } as never));
      await settle(6);
      await act(() =>
        router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } } as never),
      );
      await settle(8);
    };
    await press("m-1", "Responder");
    await type(box(), "pela metade");
    await away();
    expect(box().value).toBe("pela metade");
    expect(bar()?.textContent).toContain("Respondendo a João");
    await type(box(), "");
    await away();
    expect(bar()).toBeNull();
  });

  test("the original deleted while I write: the bar goes, says why, and the words stay", async () => {
    const state = seedState();
    const { services } = await open(state);
    await press("m-1", "Responder");
    await type(box(), "ainda vale?");
    const original = state.messages.find((m) => m.id === "m-1") as Message;
    await act(async () =>
      cacheDeletedMessage(services.queryClient, ORG_ID, { ...original, body: "", deletedAt: NOW.toISOString() }),
    );
    await settle(4);
    expect(bar()).toBeNull();
    expect(box().value).toBe("ainda vale?");
    expect(document.body.textContent).toContain("A mensagem que você estava respondendo não está mais aqui.");
  });
});

describe("Responder em thread", () => {
  const wakes = (state: FakeState) => {
    for (const a of state.agents) if (a.id === ADA_ID) a.wakeOnReply = true;
    return state;
  };

  test("both ways reach an agent that direct replies wake: here by the quote, in the thread already answering it", async () => {
    const { state } = await open(wakes(seedState()));
    await press(ADA_MESSAGE, "Responder");
    await type(box(), "no canal");
    await sendIt();
    expect(posts(state)[0]).toMatchObject({ body: "no canal", replyTo: ADA_MESSAGE });
    await press(ADA_MESSAGE, "Responder em thread");
    await settle(6);
    const side = panel() as HTMLElement;
    expect(side.querySelector(".composer-quote")?.textContent).toContain("Respondendo a Ada");
    await type(within(side).getByRole("combobox", { name: "Responder na thread" }), "na thread");
    await sendIt(side);
    expect(posts(state)[1]).toMatchObject({ body: "na thread", threadId: ADA_MESSAGE, replyTo: ADA_MESSAGE });
  });

  test("a person's message opens a plain thread; inside it there is one Responder", async () => {
    await open(wakes(seedState()));
    await press("m-1", "Responder em thread");
    await settle(6);
    const side = panel() as HTMLElement;
    expect(side.querySelector(".composer-quote")).toBeNull();
    const root = side.querySelector('[data-message-id="m-1"]') as HTMLElement;
    expect(within(root).getByRole("button", { name: "Responder" })).toBeTruthy();
    expect(within(root).queryByRole("button", { name: /thread$/ })).toBeNull();
  });

  test("a channel's draft reply stays under the panel, whose own Esc closes it", async () => {
    await open();
    await press("m-1", "Responder");
    await press("m-1", "Responder em thread");
    await settle(6);
    await act(() => Bun.sleep(120));
    await esc(document.activeElement as Element);
    await settle(4);
    expect(panel()).toBeNull();
    expect(bar()?.textContent).toContain("Respondendo a João");
  });

  test("a message whose thread holds replies says Abrir thread", async () => {
    const state = withThread();
    const api = createFakeApi(state);
    await state.openThread?.(ORG_ID, "m-1", NOW.toISOString());
    await open(state, api);
    expect(within(row("m-1")).queryByRole("button", { name: "Responder em thread" })).toBeNull();
    await press("m-1", "Abrir thread");
    await settle(6);
    expect(panel()?.textContent).toContain("e o refresh?");
  });

  test("where I can't write there is nothing to answer with, only a thread to read", async () => {
    const state = withThread();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.can = { post: false, callAgents: true, manage: false };
    const api = createFakeApi(state);
    await state.openThread?.(ORG_ID, "m-1", NOW.toISOString());
    await open(state, api);
    expect(within(row("m-1")).queryByRole("button", { name: "Responder" })).toBeNull();
    expect(within(row("m-1")).getByRole("button", { name: "Abrir thread" })).toBeTruthy();
    expect(within(row(ADA_MESSAGE)).queryByRole("button", { name: /^Responder/ })).toBeNull();
  });
});
