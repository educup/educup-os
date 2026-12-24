import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type ApiClient, ApiError, type Message } from "@agenteschat/client";
import { forgetReplyDrafts } from "@agenteschat/client/lib/reply-draft";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, NOW, ORG_ID, seedState } from "./fake-api";
import { barsFromTheStart, renderApp, screen, settle } from "./render";

barsFromTheStart();

afterEach(() => {
  cleanup();
  forgetReplyDrafts();
  localStorage.clear();
});

const JOAO = "u-joao";
const PRIVATELY = "Responder em particular";
const IN_CHANNEL = "Responder no canal";
const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const go = async (state: FakeState, url: string, api: ApiClient = createFakeApi(state)) => {
  // A thread with replies, as the server lists it.
  if (state.messages.some((m) => m.id === "t-1")) await state.openThread?.(ORG_ID, "m-1", NOW.toISOString());
  const r = await renderApp(url, { api });
  await settle(8);
  return { ...r, state, api, at: () => r.router.state.location };
};
/** The conversation on screen: the one before it is kept mounted, hidden. */
const here = () => document.querySelector('.shell__main:not([style*="display: none"]) .channel__col') as HTMLElement;
const panel = () => screen().queryByRole("complementary", { name: "Thread" }) as HTMLElement;
const row = (id: string, scope: ParentNode = here()) => scope.querySelector(`[data-message-id="${id}"]`) as Element;
const menuOf = async (el: Element) => {
  await act(async () => fireEvent.contextMenu(el, { clientX: 40, clientY: 60 }));
  await settle(2);
  return screen().getByRole("menu", { name: "Ações" });
};
const offered = async (el: Element, name: string) => {
  const menu = await menuOf(el);
  const found = within(menu).queryByRole("menuitem", { name }) !== null;
  await act(async () => fireEvent.keyDown(menu, { key: "Escape" }));
  await settle(1);
  return found;
};
const pick = async (el: Element, name: string) => {
  await click(within(await menuOf(el)).getByRole("menuitem", { name }));
  await settle(10);
  await act(() => Bun.sleep(100));
};
const box = () => here().querySelector("textarea") as HTMLTextAreaElement;
const bar = () => here().querySelector(".composer-quote")?.textContent;
const sendIt = async () => {
  await click(within(here()).getByRole("button", { name: "Enviar" }));
  await settle(6);
};
const posts = (state: FakeState) => state.calls.filter((c) => c.method === "chat.post");
const said = (id: string, author: Message["author"], body: string, more: Partial<Message> = {}) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author,
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(NOW.getTime() - 60_000).toISOString(),
    ...more,
  }) as Message;
const channelUrl = `/org/${ORG_ID}/c/${ENG_ID}`;
/** João's `t-1` in the thread under `m-1`, opened in its panel. */
const inPanel = async (state: FakeState) => {
  const r = await go(state, channelUrl);
  await click(within(row("m-1") as HTMLElement).getByRole("button", { name: /thread$/ }));
  await settle(8);
  return r;
};
const threaded = () => {
  const state = seedState();
  state.messages.push(said("t-1", { type: "person", id: JOAO }, "e o refresh?", { threadId: "m-1" }));
  return state;
};

describe("Reply privately", () => {
  test("opens my DM with who wrote it, its box focused, and what goes there quotes the original, which opens from it", async () => {
    const { state, at } = await go(seedState(), channelUrl);
    await pick(row("m-1"), PRIVATELY);
    expect(at().pathname).toBe(`/org/${ORG_ID}/dm/person/${JOAO}`);
    expect(bar()).toContain("Respondendo a João");
    expect(bar()).toContain("· #eng");
    expect(document.activeElement).toBe(box());
    await type(box(), "te explico aqui");
    await sendIt();
    const dm = state.dms.find((d) => d.with.id === JOAO)?.channelId;
    expect(posts(state).map((c) => [c.args[1], c.args[2]])).toEqual([
      [dm, expect.objectContaining({ body: "te explico aqui", replyTo: "m-1" })],
    ]);
    expect(bar()).toBeUndefined();
    await click(screen().getByRole("button", { name: /^Resposta a João · #eng: .*login/ }));
    await settle(8);
    expect(at().pathname).toBe(channelUrl);
    expect(at().search).toMatchObject({ m: "m-1" });
  });

  test("a thread's message opens its thread from the quote; an agent I talk to is answered in its DM", async () => {
    const state = threaded();
    const { at } = await inPanel(state);
    await pick(row("t-1", panel()), PRIVATELY);
    await type(box(), "sobre o refresh");
    await sendIt();
    await click(screen().getByRole("button", { name: /^Resposta a João · #eng: e o refresh/ }));
    await settle(8);
    expect([at().pathname, at().search]).toEqual([channelUrl, { m: "m-1", thread: "m-1", tm: "t-1" }]);
    cleanup();
    const again = await go(seedState(), channelUrl);
    await pick(row("m-2"), PRIVATELY);
    expect(again.at().pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
    expect(bar()).toContain("Respondendo a Ada");
  });

  test("what I had typed in the DM stays, and × takes only the quote", async () => {
    const { router, state } = await go(seedState(), `/org/${ORG_ID}/dm/person/${JOAO}`);
    await type(box(), "pela metade");
    await act(() =>
      router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } } as never),
    );
    await settle(8);
    await pick(row("m-1"), PRIVATELY);
    expect(box().value).toBe("pela metade");
    expect(bar()).toContain("Respondendo a João");
    await click(screen().getByRole("button", { name: "Cancelar resposta" }));
    expect(bar()).toBeUndefined();
    expect(box().value).toBe("pela metade");
    await sendIt();
    expect(posts(state)[0]?.args[2]).not.toHaveProperty("replyTo");
  });

  test("not offered on mine, an app's, a confidential one, who left, or an agent that doesn't answer me", async () => {
    const state = seedState();
    const me = state.me?.user.id ?? "";
    state.messages.push(
      said("x-mine", { type: "person", id: me }, "minha"),
      said("x-left", { type: "person", id: "u-gone" }, "de quem saiu"),
      said("x-app", { type: "app", id: "app-1" }, "de um app"),
      said("x-sealed", { type: "person", id: JOAO }, "sigilosa", { meta: { confidential: true } }),
    );
    for (const a of state.agents)
      if (a.id === ADA_ID) Object.assign(a, { audienceMode: "people", audience: { mode: "people", userIds: [JOAO] } });
    await go(state, channelUrl);
    for (const id of ["x-mine", "x-left", "x-app", "x-sealed", "m-2"])
      expect([id, await offered(row(id), PRIVATELY)]).toEqual([id, false]);
    expect(await offered(row("m-1"), PRIVATELY)).toBe(true);
  });

  test("not in our own DM; someone who can't be written to says why, and I stay where I was", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const { channelId } = await api.dms.open(ORG_ID, { userId: JOAO });
    state.messages.push(said("d-1", { type: "person", id: JOAO }, "oi na DM", { channelId }));
    await go(state, `/org/${ORG_ID}/dm/person/${JOAO}`, api);
    expect(await offered(row("d-1"), PRIVATELY)).toBe(false);
    cleanup();
    const blocked = seedState();
    const refusing = createFakeApi(blocked);
    refusing.dms.open = async () => {
      throw new ApiError(403, "forbidden", "Blocked");
    };
    const { at } = await go(blocked, channelUrl, refusing);
    await pick(row("m-1"), PRIVATELY);
    expect(at().pathname).toBe(channelUrl);
    expect(bar()).toBeUndefined();
  });
});

describe("Reply in channel", () => {
  test("from the panel: it closes, the channel's box takes the quote over its draft, and the thread keeps its own", async () => {
    const { state } = await inPanel(threaded());
    await type(box(), "já no canal");
    const inThread = () =>
      within(panel()).getByRole("combobox", { name: "Responder na thread" }) as HTMLTextAreaElement;
    await type(inThread(), "ainda na thread");
    await pick(row("t-1", panel()), IN_CHANNEL);
    expect(panel()).toBeNull();
    expect(box().value).toBe("já no canal");
    expect(bar()).toContain("Respondendo a João");
    expect(document.activeElement).toBe(box());
    await sendIt();
    expect(posts(state)[0]?.args[2]).toMatchObject({ body: "já no canal", replyTo: "t-1" });
    expect(posts(state)[0]?.args[2]).not.toHaveProperty("threadId");
    // The quote opens the thread at that message, whose unsent words are still there.
    await click(screen().getByRole("button", { name: /^Resposta a João: e o refresh/ }));
    await settle(8);
    expect(inThread().value).toBe("ainda na thread");
  });

  test("from the Threads page it goes to the channel", async () => {
    const { at } = await go(threaded(), `/org/${ORG_ID}/threads`);
    await click(screen().getAllByRole("button", { name: /login/ })[0] as Element);
    await settle(8);
    await pick(document.querySelector('[data-message-id="t-1"]') as Element, IN_CHANNEL);
    expect(at().pathname).toBe(channelUrl);
    expect(panel()).toBeNull();
    expect(bar()).toContain("Respondendo a João");
  });

  test("only inside a thread, and only where I can write in its channel", async () => {
    await go(threaded(), channelUrl);
    expect(await offered(row("m-1"), IN_CHANNEL)).toBe(false);
    cleanup();
    const state = threaded();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.can = { post: false, callAgents: true, manage: false };
    await inPanel(state);
    expect(await offered(row("t-1", panel()), IN_CHANNEL)).toBe(false);
  });
});
