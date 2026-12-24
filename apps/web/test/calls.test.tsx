import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallRecapCard, Message } from "@agenteschat/client";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { act, cleanup, fireEvent, renderHook, waitFor, within } from "@testing-library/react";
import { keepRoom } from "@/calls/CallStage";
import { useUntil } from "@/calls/CallTile";
import { type CallMedia, type CallMediaHandlers, type ConnectCallMedia, voiceLevels } from "@/calls/media";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { type FakeRoom, fakeCallMedia, fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

type State = ReturnType<typeof seedState>;

const click = async (el: HTMLElement, rounds = 8) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const open = async (state: State) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
};

/** #eng as a voice channel: its page shows the whole call. */
const voiceChannel = (state: State) => {
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = true;
  return state;
};

/** #eng with a call going on: Ada in it, dressed by `room`. */
const withCall = (state: State, room: FakeRoom = {}, agents = [ADA_ID]) => {
  voiceChannel(state);
  state.voiceCalls = fakeVoiceCalls({
    room,
    live: [
      {
        id: "call-eng",
        channelId: ENG_ID,
        kind: "channel",
        state: "live",
        startedAt: NOW.toISOString(),
        endedAt: null,
        endReason: null,
        participants: agents.map((id) => ({ kind: "agent" as const, id, state: "in" as const, voice: "on" as const })),
      },
    ],
  });
  return state;
};

const stage = () => screen().getByRole("region", { name: "A chamada" });

describe("calls in a conversation", () => {
  test("off for the workspace: no call button, no bar", async () => {
    await open(seedState());
    expect(screen().queryByRole("button", { name: "Iniciar chamada" })).toBeNull();
    expect(screen().queryByRole("button", { name: "Entrar" })).toBeNull();
  });

  test("someone's call: Join; in it, the tiles (Ada listening, with no chip for it), captions, and leaving says so", async () => {
    const state = withCall(seedState(), {
      captions: [
        { id: "k1", speaker: `a:${ADA_ID}`, text: "O deploy das 10h falhou na migração.", final: true, lang: "pt" },
      ],
    });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = stage();
    expect(room.textContent).toContain("Ada");
    expect(room.textContent).not.toContain("Ouvindo");
    expect(room.textContent).toContain("Você");
    expect(within(room).getByRole("region", { name: "Legendas" }).textContent).toContain("falhou na migração");
    await click(within(room).getByRole("button", { name: "Sair" }));
    expect(screen().getByText("Você saiu da chamada.")).toBeTruthy();
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
  });

  test("at the month's voice cap: the muted mark tells why and when voice comes back", async () => {
    await open(withCall(seedState(), { capped: true }));
    await click(screen().getByRole("button", { name: "Entrar" }));
    const mark = within(stage()).getByRole("img", { name: /O tempo de voz deste mês acabou/ });
    expect(mark.getAttribute("title")).toContain("Ada continua ouvindo");
    expect(mark.getAttribute("title")).toContain("1 de janeiro");
  });

  test("an agent waiting for its voice reads as joining in a moment, never as full", async () => {
    const state = withCall(seedState());
    const call = state.voiceCalls?.live[0];
    call?.participants.push({ kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" });
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    expect(stage().textContent).toContain("Atlas entra em instantes");
  });

  test("the header button starts the call; invite an agent asks the server", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls();
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    expect(state.calls.some((c) => c.method === "calls.start" && c.args[0] === ENG_ID)).toBe(true);
    await click(within(stage()).getByRole("button", { name: "Convidar um agente" }));
    const dialog = screen().getByRole("dialog", { name: "Convidar um agente" });
    await click(within(dialog).getByRole("button", { name: /Atlas/ }));
    expect(state.calls.some((c) => c.method === "calls.inviteAgent" && c.args[1] === ATLAS_ID)).toBe(true);
  });

  test("outside a voice channel: a bar with who is in the call, and its controls and Open in one row", async () => {
    const state = withCall(seedState(), { speaking: [`a:${ADA_ID}`] });
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    const faces = [...bar.querySelectorAll<HTMLElement>(".call-strip__faces .call-face")];
    expect(faces).toHaveLength(2);
    const speaking = faces.filter((f) => f.querySelector<HTMLElement>(".ac-avatar")?.dataset.speaking !== undefined);
    expect(speaking.map((f) => f.getAttribute("aria-label"))).toEqual(["Ada"]);
    // The kit lays out its controls and what sits after leave in one row, icons only.
    const row = bar.querySelector(".ac-call-controls--sm .ac-call-controls__row");
    for (const name of ["Silenciar", "Sair", "Abrir a chamada"])
      expect(row?.contains(within(bar).getByRole("button", { name }))).toBe(true);
    expect(bar.querySelector(".ac-btn__label")).toBeNull();
    await click(within(bar).getByRole("button", { name: "Abrir a chamada" }));
    expect(stage().textContent).toContain("Ada");
  });

  test("away from its conversation: the small window keeps the controls and Back in one row", async () => {
    const state = withCall(seedState());
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = false;
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    await click(within(nav).getByRole("link", { name: /general/ }));
    const mini = document.querySelector<HTMLElement>(".call-mini");
    if (!mini) throw new Error("no small window");
    const row = mini.querySelector(".ac-call-controls--sm .ac-call-controls__row");
    for (const name of ["Silenciar", "Sair", "Voltar para a chamada"])
      expect(row?.contains(within(mini).getByRole("button", { name }))).toBe(true);
  });

  test("no WebRTC here: the way out is the browser, and the call started on the server is left at once", async () => {
    const state = voiceChannel(seedState());
    state.voiceCalls = fakeVoiceCalls({ room: { fail: "no_webrtc" } });
    await open(state);
    await click(screen().getAllByRole("button", { name: "Iniciar chamada" })[0] as HTMLElement);
    expect(screen().getByRole("alert").textContent).toContain("Abrir no navegador");
    expect(state.calls.some((c) => c.method === "calls.leave")).toBe(true);
  });
});

const recap = (patch: Partial<CallRecapCard> = {}): CallRecapCard => ({
  v: 1,
  callId: "call-eng",
  title: "Standup",
  startedAt: NOW.toISOString(),
  endedAt: new Date(NOW.getTime() + 14 * 60_000).toISOString(),
  durationMs: 14 * 60_000,
  participants: [
    { kind: "person", id: "u-walter", name: "Walter" },
    { kind: "agent", id: ADA_ID, name: "Ada" },
  ],
  actionItems: [
    { id: "i1", text: "Tentar a migração de novo", owner: { kind: "agent", id: ADA_ID }, due: null, taskNumber: null },
  ],
  decisions: ["O lançamento do iOS espera os novos ícones."],
  sections: [{ title: "Deploy", text: "A migração travou a tabela.", atMs: 65_000 }],
  words: 320,
  state: "posted",
  ...patch,
});

const recapMessage = (card: CallRecapCard): Message => ({
  id: "m-recap",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "Call recap: Standup",
  mentionedAgentIds: [],
  agentRunId: null,
  meta: { bodyCode: "call_recap", bodyParams: { name: "Standup" }, callRecap: card },
  createdAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
});

describe("the call's recap", () => {
  test("action items with their owners first, decisions, Make tasks once, and the transcript", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls({
      recaps: { "call-eng": recap() },
      transcripts: {
        "call-eng": [
          { speaker: `u:u-walter`, startMs: 0, endMs: 2000, text: "Bom dia.", lang: "pt" },
          { speaker: `a:${ADA_ID}`, startMs: 3000, endMs: 6000, text: "O login foi corrigido.", lang: "pt" },
        ],
      },
    });
    state.messages.push(recapMessage(recap()));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect(card.textContent).toContain("Standup terminou");
    expect(card.textContent).toContain("14 minutos");
    expect(card.textContent).toContain("Tentar a migração de novo");
    expect(card.textContent).toContain("O lançamento do iOS espera os novos ícones.");
    await click(within(card).getByRole("button", { name: "Criar tarefas" }));
    expect(state.calls.some((c) => c.method === "calls.makeTasks")).toBe(true);
    await click(within(card).getByRole("button", { name: "Abrir o resumo" }));
    const panel = screen().getByRole("dialog", { name: "Standup" });
    // Kit tabs move on the press, as a pointer does.
    await act(async () => fireEvent.mouseDown(within(panel).getByRole("tab", { name: "Transcrição" }), { button: 0 }));
    await settle(8);
    expect(panel.textContent).toContain("O login foi corrigido.");
  });

  test("tasks made: the button stays, done and disabled", async () => {
    const state = seedState();
    state.voiceCalls = fakeVoiceCalls();
    const made = recap({ state: "tasks_made" });
    made.actionItems = made.actionItems.map((item) => ({ ...item, taskNumber: 42 }));
    state.messages.push(recapMessage(made));
    await open(state);
    const card = screen().getByRole("region", { name: "Abrir o resumo" });
    expect((within(card).getByRole("button", { name: "Tarefas criadas" }) as HTMLButtonElement).disabled).toBe(true);
    expect(card.textContent).toContain("#42");
  });
});

describe("a call ringing me", () => {
  test("the ring names who calls; Answer joins that conversation's call, Decline tells the server", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = { type: "call.ringing", callId: "call-eng", channelId: ENG_ID, from: { kind: "agent", id: ATLAS_ID } };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Atlas está ligando" });
    await click(within(dialog).getByRole("button", { name: "Recusar" }));
    expect(state.calls.some((c) => c.method === "calls.decline" && c.args[0] === "call-eng")).toBe(true);
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    await click(
      within(screen().getByRole("dialog", { name: "Atlas está ligando" })).getByRole("button", { name: "Atender" }),
    );
    expect(state.calls.some((c) => c.method === "calls.start" && c.args[0] === ENG_ID)).toBe(true);
    expect(screen().queryByRole("dialog", { name: "Atlas está ligando" })).toBeNull();
  });
});

describe("a call ringing me from a DM I don't have yet", () => {
  test("the ring says who calls alone, never a place with no name", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = {
      type: "call.ringing",
      callId: "call-new",
      channelId: "dm-just-opened",
      from: { kind: "agent", id: ATLAS_ID },
    };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    const dialog = screen().getByRole("dialog", { name: "Atlas está ligando" });
    expect(dialog.textContent).not.toContain("Chamada de voz");
  });
});

describe("answering a call from a DM with no message yet", () => {
  test("Answer opens that DM at its own address, not a channel that doesn't exist", async () => {
    const state = withCall(seedState());
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const ring = {
      type: "call.ringing",
      callId: "call-dm",
      channelId: "dm-u-joao",
      from: { kind: "person", id: "u-joao" },
    };
    const socket = r.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? r.sockets.last();
    await act(async () => socket.open());
    await act(async () => socket.push({ type: "event", scope: "user", event: ring }));
    await settle(6);
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Atender" }));
    await settle(6);
    expect(r.router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/person/u-joao`);
  });
});

test("the room's code is asked for at the press, before the server has answered", async () => {
  const api = createFakeApi(withCall(seedState()));
  const order: string[] = [];
  const start = api.calls.start;
  api.calls.start = async (...args) => {
    order.push("server asked");
    const answer = await start(...args);
    order.push("server answered");
    return answer;
  };
  const connect: ConnectCallMedia = Object.assign(fakeCallMedia(api), { prepare: () => void order.push("code") });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, connectCall: connect });
  await settle(6);
  await click(screen().getByRole("button", { name: "Entrar" }));
  expect(order).toEqual(["code", "server asked", "server answered"]);
  expect(stage().textContent).toContain("Ada");
});

describe("a call that goes on", () => {
  /** In #eng's call with Ada, João and Rui, and the room in the test's hands. */
  async function going() {
    const state = withCall(seedState(), {}, [ADA_ID]);
    state.voiceCalls?.live[0]?.participants.push(
      ...["u-joao", "u-rui"].map((id) => ({ kind: "person" as const, id, state: "in" as const, voice: null })),
    );
    const api = createFakeApi(state);
    let on: CallMediaHandlers | undefined;
    const connect: ConnectCallMedia = async (_join, options) => {
      on = options.on;
      const level = { current: 0 };
      return {
        setMic: async () => {},
        setCamera: async () => {},
        setScreen: async () => {},
        attachVideo: () => () => {},
        level: () => level,
        disconnect: () => {},
      };
    };
    const member = (kind: "person" | "agent", id: string, speaking = false): CallMember => ({
      identity: callIdentity(kind, id),
      kind,
      id,
      speaking,
      micOn: true,
      cameraOn: false,
      screenOn: false,
      activity: kind === "agent" ? "listening" : null,
      voice: kind === "agent" ? "on" : null,
    });
    /** The room says who is in it, new objects each time, as the real one does. */
    const says = (speaking: string | null) =>
      act(async () =>
        on?.members([
          member("person", "u-walter", speaking === "u-walter"),
          member("person", "u-joao", speaking === "u-joao"),
          member("person", "u-rui", speaking === "u-rui"),
          member("agent", ADA_ID, speaking === ADA_ID),
        ]),
      );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api, connectCall: connect });
    await settle(6);
    await click(screen().getByRole("button", { name: "Entrar" }));
    await says(null);
    return { says };
  }
  const tile = (id: string) => stage().querySelector<HTMLElement>(`[data-call-identity$="${id}"] .ac-call-tile`);

  test("who speaks is marked on its tile and in the channel's list, and the mark goes when they stop", async () => {
    const { says } = await going();
    const marked = () =>
      [...document.querySelectorAll<HTMLElement>(".voice-roster__row")]
        .filter((row) => row.querySelector<HTMLElement>(".ac-avatar")?.dataset.speaking !== undefined)
        .map((row) => row.querySelector(".voice-roster__name")?.textContent);
    await says("u-joao");
    expect(tile("u-joao")?.dataset.speaking).toBeDefined();
    expect(tile("u-walter")?.dataset.speaking).toBeUndefined();
    expect(new Set(marked())).toEqual(new Set(["João"]));
    await says(null);
    expect(tile("u-joao")?.dataset.speaking).toBeUndefined();
    expect(marked()).toEqual([]);
  });

  test("a face drawn before there is a room moves with its voice once there is one", () => {
    let room: CallMedia | null = null;
    const level = voiceLevels(() => room);
    const face = level(`a:${ADA_ID}`);
    expect(face.current).toBe(0);
    const voice = { current: 0.6 };
    room = { level: (identity: string) => (identity === `a:${ADA_ID}` ? voice : { current: 0 }) } as CallMedia;
    expect(face.current).toBe(0.6);
    voice.current = 0.2;
    expect(level(`a:${ADA_ID}`)).toBe(face);
    expect(face.current).toBe(0.2);
    room = null;
    expect(face.current).toBe(0);
  });

  test("captions keep the room they needed, so shorter ones move nothing; another width is read again", () => {
    let laid: (width: number, height: number) => void = () => {};
    const real = globalThis.ResizeObserver;
    let watching = 0;
    globalThis.ResizeObserver = class {
      constructor(says: ResizeObserverCallback) {
        laid = (width, height) => says([{ contentRect: { width, height } } as ResizeObserverEntry], this as never);
      }
      observe() {
        watching++;
      }
      unobserve() {}
      disconnect() {
        watching--;
      }
    } as never;
    try {
      const box = document.createElement("section");
      const end = keepRoom(box);
      laid(600, 24);
      laid(600, 80);
      expect(box.style.minHeight).toBe("80px");
      // Narrower: the words wrap otherwise, and the room they need there is the one kept.
      laid(400, 80);
      expect(box.style.minHeight).toBe("");
      laid(400, 104);
      expect(box.style.minHeight).toBe("104px");
      end?.();
      expect(watching).toBe(0);
    } finally {
      globalThis.ResizeObserver = real;
    }
  });

  test("an agent's happy face ends when it is over, with nothing else drawing its tile", async () => {
    expect(renderHook(() => useUntil(0)).result.current).toBe(false);
    const soon = Date.now() + 60;
    const happy = renderHook(() => useUntil(soon));
    expect(happy.result.current).toBe(true);
    await waitFor(() => expect(happy.result.current).toBe(false));
  });
});

describe("worst-case data", () => {
  test("long names, a long recap and many in the call keep every control reachable", async () => {
    const state = withCall(seedState(), {
      capped: true,
      captions: [
        {
          id: "k1",
          speaker: `a:${ADA_ID}`,
          text: "bartholomew.fitzgerald@northwind-industries-holdings.example.com asked for the quarterly reconciliation",
          final: true,
          lang: "en",
        },
      ],
    });
    for (const a of state.agents) if (a.id === ADA_ID) a.name = "Aleksandra Wiśniewska-Kowalczyk";
    const call = state.voiceCalls?.live[0];
    call?.participants.push(
      { kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" },
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: "person" as const,
        id: `u-guest-${i}`,
        state: "in" as const,
        voice: null,
      })),
    );
    state.messages.push(
      recapMessage(
        recap({
          title: "Quarterly reconciliation with Northwind Industries Holdings and the finance team",
          actionItems: Array.from({ length: 8 }, (_, i) => ({
            id: `i${i}`,
            text: `Send bartholomew.fitzgerald@northwind-industries-holdings.example.com the reconciled ledger ${i + 1}`,
            owner: { kind: "agent" as const, id: ADA_ID },
            due: "2027-01-15",
            taskNumber: null,
          })),
        }),
      ),
    );
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const room = stage();
    expect(room.textContent).toContain("Aleksandra Wiśniewska-Kowalczyk");
    expect(room.textContent).toContain("Atlas entra em instantes");
    expect(within(room).getByRole("button", { name: "Sair" })).toBeTruthy();
    expect(screen().getByRole("region", { name: "Abrir o resumo" }).textContent).toContain("ledger 8");
  });

  test("the bar over a conversation: a long name and many in the call show five faces and keep every control", async () => {
    const state = withCall(seedState(), { speaking: [`a:${ADA_ID}`] });
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) {
      eng.voice = false;
      eng.name = "quarterly-finance-reconciliation";
    }
    const call = state.voiceCalls?.live[0];
    call?.participants.push(
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: "person" as const,
        id: `u-guest-${i}`,
        state: "in" as const,
        voice: null,
      })),
    );
    await open(state);
    await click(screen().getByRole("button", { name: "Entrar" }));
    const bar = document.querySelector<HTMLElement>(".call-strip[data-channel]");
    if (!bar) throw new Error("no call bar");
    expect(bar.querySelectorAll(".call-face")).toHaveLength(5);
    for (const name of ["Silenciar", "Legendas", "Sair", "Abrir a chamada"])
      expect(within(bar).getByRole("button", { name })).toBeTruthy();
  });
});
