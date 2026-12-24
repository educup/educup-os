import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type Channel, type DirectMessage, keys, type Message } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { useAgentBrainOpener } from "@/components/agent-brain-opener";
import { usePlanToast } from "@/components/BillingLinkButton";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, GENERAL_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { headerSearchBox, renderApp, renderPage, screen, settle, shownHeader } from "./render";
import { countDraws } from "./renders";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

type State = ReturnType<typeof seedState>;
const channelPath = (id: string) => `/org/${ORG_ID}/c/${id}`;
const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};

/** #eng and #general both opened and settled, #eng on screen. */
async function bothKept(state: State = seedState()) {
  const app = await renderApp(channelPath(ENG_ID), { api: createFakeApi(state) });
  await settle(8);
  const go = async (channelId: string) => {
    await act(() => app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
    await settle(10);
  };
  await go(GENERAL_ID);
  await go(ENG_ID);
  await go(GENERAL_ID);
  await go(ENG_ID);
  return { ...app, state, go, draws: countDraws(app.container) };
}

describe("a conversation draws only when it has something to draw", () => {
  test("the counter sees what draws", async () => {
    const app = await renderApp(channelPath(GENERAL_ID), { api: createFakeApi(seedState()) });
    const draws = countDraws(app.container);
    await act(() =>
      app.router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: ENG_ID } }),
    );
    await settle(8);
    expect(draws.of("ChannelView")).toBeGreaterThan(0);
    expect(draws.of("MessageRow")).toBeGreaterThan(0);
  });

  test("going to a kept one draws its page once, not its header nor its messages; the one left draws nothing", async () => {
    // Looked at, so each visit marks it read.
    const focus = spyOn(document, "hasFocus").mockReturnValue(true);
    const { go, draws } = await bothKept();
    await go(GENERAL_ID);
    focus.mockRestore();
    // Once, as it shows. The one left behind, the page's address and the three states of the read mark drew it too.
    expect(draws.of("ChannelView")).toBe(1);
    expect(draws.of("ChannelHeader")).toBe(0);
    expect(draws.of("MessageRow")).toBe(0);
  });

  test("kept off screen, a page elsewhere draws none of them", async () => {
    const { router, draws } = await bothKept();
    const visit = async (to: "/org/$orgId/issues" | "/org/$orgId/agents" | "/org/$orgId/home") => {
      draws.forget();
      await act(() => router.navigate({ to, params: { orgId: ORG_ID } }));
      await settle(8);
    };
    const drawn = (names: string[]) => names.filter((name) => draws.of(name) > 0);
    const page = ["ChannelView", "ChannelHeader", "ConversationCall", "MessageRow"];
    await visit("/org/$orgId/issues");
    expect(drawn(page)).toEqual([]);
    // Once away, not even what shares the workspace's search or its calls.
    for (const to of ["/org/$orgId/agents", "/org/$orgId/home"] as const) {
      await visit(to);
      expect(drawn([...page, "MembersColumn", "HeaderSearch", "InCallMembers"])).toEqual([]);
    }
  });

  test("my own reading of a message, told back, draws no row; someone's reading that a row shows draws it", async () => {
    const { services, draws } = await bothKept();
    const heard = async (delivery: Message["delivery"]) => {
      draws.forget();
      await act(async () =>
        services.queryClient.setQueryData<Message[]>(keys.messages(ORG_ID, ENG_ID), (list) =>
          list?.map((m, i) => (i === 0 ? { ...m, delivery } : m)),
        ),
      );
      await settle(2);
      return draws.of("MessageRow");
    };
    const at = NOW.toISOString();
    expect(await heard({ readCount: 0, deliveredAt: null, readAt: null })).toBe(0);
    expect(await heard({ readCount: 0, deliveredAt: at, readAt: null })).toBe(0);
    expect(await heard({ readCount: 3, deliveredAt: at, readAt: at })).toBeGreaterThan(0);
    expect(within(screen().getByRole("main")).getByRole("img", { name: /3$/ }).textContent).toContain("3");
  });

  test("its lists read again with the same answer draw nothing", async () => {
    const { services, draws } = await bothKept();
    for (const queryKey of [keys.channelThreads(ORG_ID, ENG_ID, "all"), keys.messages(ORG_ID, ENG_ID)]) {
      draws.forget();
      await act(() => services.queryClient.invalidateQueries({ queryKey }));
      await settle(6);
      expect([queryKey, draws.of("ChannelView")]).toEqual([queryKey, 0]);
    }
  });

  test("what comes in another conversation, in the lists of channels and of direct messages, draws nothing", async () => {
    const seeded = seedState();
    seeded.dms = [{ channelId: "c-dm-joao", with: { type: "person", id: "u-joao", name: "João", handle: null } }];
    const { services, draws } = await bothKept(seeded);
    const { queryClient } = services;
    draws.forget();
    await act(async () =>
      queryClient.setQueryData<Channel[]>(keys.channels(ORG_ID), (list) =>
        list?.map((c) => (c.id === GENERAL_ID ? { ...c, unreadCount: (c.unreadCount ?? 0) + 1 } : c)),
      ),
    );
    await settle(4);
    expect(draws.of("ChannelView")).toBe(0);
    const dms = queryClient.getQueryData<DirectMessage[]>(keys.dms(ORG_ID));
    expect(dms?.length).toBeGreaterThan(0);
    await act(async () =>
      queryClient.setQueryData<DirectMessage[]>(keys.dms(ORG_ID), (list) =>
        list?.map((d) => ({ ...d, unread: (d.unread ?? 0) + 1 })),
      ),
    );
    await settle(4);
    expect(draws.of("ChannelView")).toBe(0);
    // Its own row is its business.
    await act(async () =>
      queryClient.setQueryData<Channel[]>(keys.channels(ORG_ID), (list) =>
        list?.map((c) => (c.id === ENG_ID ? { ...c, name: "eng-novo" } : c)),
      ),
    );
    await settle(4);
    expect(draws.of("ChannelView")).toBeGreaterThan(0);
    expect(shownHeader().textContent).toContain("eng-novo");
  });

  test("back on screen, it shows what came while it was away", async () => {
    const { go, services, state } = await bothKept();
    await go(GENERAL_ID);
    const last = state.messages.filter((m) => m.channelId === ENG_ID).at(-1);
    state.messages.push({
      id: "m-away",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "cheguei enquanto você estava fora",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(Date.parse(last?.createdAt ?? NOW.toISOString()) + 1000).toISOString(),
    });
    await act(() => services.queryClient.invalidateQueries());
    await go(ENG_ID);
    expect(screen().getByRole("main").textContent).toContain("cheguei enquanto você estava fora");
  });
});

describe("what the conversation reads for a press only", () => {
  test("the plan's toast leaves from the page the person is on when they press it", async () => {
    const state = seedState();
    state.authConfig = { ...state.authConfig, billingUrl: "https://billing.example.com" };
    const Probe = () => {
      const show = usePlanToast();
      return (
        <button type="button" onClick={() => show("Só com um plano")}>
          avisar
        </button>
      );
    };
    const api = createFakeApi(state);
    const billingLink = spyOn(api.orgs, "billingLink");
    const { router, container } = await renderPage(<Probe />, { api, org: true });
    const draws = countDraws(container);
    await settle(4);
    await click(screen().getByRole("button", { name: "avisar" }));
    draws.forget();
    await act(() => router.navigate({ to: "/depois" as never }));
    await settle(4);
    expect(draws.of("Probe")).toBe(0);
    const action = screen()
      .getAllByRole("button")
      .find((b) => b.textContent !== "avisar" && b.textContent?.trim()) as HTMLElement;
    await click(action);
    expect(billingLink.mock.calls.map((call) => call[2])).toEqual(["/depois"]);
  });

  test('the way to an agent\'s "Who thinks" is worked out when pressed: a new page draws nobody who holds it', async () => {
    const Probe = () => {
      useAgentBrainOpener();
      return null;
    };
    const { router, container } = await renderPage(<Probe />, { api: createFakeApi(seedState()), org: true });
    await settle(8);
    const draws = countDraws(container);
    await act(() => router.navigate({ to: "/depois" as never }));
    await settle(4);
    expect(draws.of("Probe")).toBe(0);
  });

  test("words typed in the header's search draw the search, not the conversation, and hold through a switch", async () => {
    const { go, draws } = await bothKept();
    const box = headerSearchBox();
    draws.forget();
    await act(async () => fireEvent.change(box, { target: { value: "zebra" } }));
    await settle(2);
    expect(draws.of("HeaderSearch")).toBeGreaterThan(0);
    expect(draws.of("ChannelView")).toBe(0);
    await go(GENERAL_ID);
    expect(headerSearchBox().value).toBe("zebra");
  });

  test("the header of a kept conversation keeps its icon while the person is elsewhere", async () => {
    const { go } = await bothKept();
    await go(GENERAL_ID);
    const icons = document.querySelectorAll(".channel__header .channel__search-icon");
    expect(icons).toHaveLength(document.querySelectorAll(".shell__main > .channel__header").length);
    // A chip the person puts in is theirs: the field stays with it.
    expect(within(shownHeader()).queryByRole("combobox", { name: "Buscar" })).toBeNull();
  });
});

describe("a call and the conversations around it", () => {
  const call = {
    id: "call-eng",
    channelId: ENG_ID,
    kind: "channel" as const,
    state: "live" as const,
    startedAt: NOW.toISOString(),
    endedAt: null,
    endReason: null,
    participants: [{ kind: "agent" as const, id: ADA_ID, state: "in" as const, voice: "on" as const }],
  };

  test("a ring draws its own dialog, no conversation", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({ room: {}, live: [call] });
    const { sockets, draws } = await bothKept(state);
    const socket = sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? sockets.last();
    await act(async () => socket.open());
    await settle(8);
    draws.forget();
    const event = {
      type: "call.ringing",
      callId: "call-eng",
      channelId: ENG_ID,
      from: { kind: "agent", id: ATLAS_ID },
    };
    await act(async () => socket.push({ type: "event", scope: "user", event } as never));
    await settle(6);
    expect(screen().getByRole("dialog", { name: "Atlas está ligando" })).toBeTruthy();
    expect(draws.of("ChannelView")).toBe(0);
  });

  test("left from the small window while its conversation is off screen: back there, the call that goes on is there to join", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({ room: {}, live: [call] });
    const { go } = await bothKept(state);
    await click(within(screen().getByRole("main")).getByRole("button", { name: "Entrar" }));
    await go(GENERAL_ID);
    await click(screen().getAllByRole("button", { name: "Sair" })[0] as HTMLElement);
    await go(ENG_ID);
    expect(within(screen().getByRole("main")).getByRole("button", { name: "Entrar" })).toBeTruthy();
    expect(within(screen().getByRole("main")).queryByRole("button", { name: "Sair" })).toBeNull();
  });
});
