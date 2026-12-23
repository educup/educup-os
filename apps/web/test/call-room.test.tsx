import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { ConnectCallMedia } from "@/calls/media";
import { createFakeApi, ENG_ID, GENERAL_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { FakeParticipant, fakeLiveKit, has, roomPlan, rooms } from "./fakes/call-room";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

mock.module("livekit-client", fakeLiveKit);

/**
 * The call's room on the web. Cameras and shared screens: each tile's `<video>` holds the track its person has now, whether it was on
 * before I joined, came after, went, came back or was replaced, and lets go of the one before. Joining: what is asked for at once. Through the app's own
 * room code over a room that fires LiveKit's events in LiveKit's order (`fakes/call-room.ts`).
 */

const connect: ConnectCallMedia = async (join, options) =>
  (await import("../src/calls/media-room")).connectRoom(join, options);

let joao: FakeParticipant;
let rui: FakeParticipant;

beforeEach(() => {
  joao = new FakeParticipant("u:u-joao");
  rui = new FakeParticipant("u:u-rui");
  roomPlan.people = [joao, rui];
  roomPlan.ready = Promise.resolve();
  roomPlan.mic = undefined;
  rooms.length = 0;
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const room = () => {
  const last = rooms.at(-1);
  if (!last) throw new Error("no room");
  return last;
};
const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(8);
};
/** The room says something, and the page takes it in. */
const says = async <T,>(what: () => T) => {
  let out!: T;
  await act(async () => {
    out = what();
  });
  await settle(2);
  return out;
};

/** #eng with João and Rui in its call; `voice`: the whole call shows there, else a bar with Open. */
async function join({ voice = true } = {}) {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.voice = voice;
  state.voiceCalls = fakeVoiceCalls({
    live: [
      {
        id: "call-eng",
        channelId: ENG_ID,
        kind: "channel",
        state: "live",
        startedAt: NOW.toISOString(),
        endedAt: null,
        endReason: null,
        participants: ["u-joao", "u-rui"].map((id) => ({
          kind: "person" as const,
          id,
          state: "in" as const,
          voice: null,
        })),
      },
    ],
  });
  const app = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state), connectCall: connect });
  await settle(6);
  await click(screen().getByRole("button", { name: "Entrar" }));
  return app;
}

const bar = () => {
  const strip = document.querySelector<HTMLElement>(".call-strip[data-channel]");
  if (!strip) throw new Error("no call bar");
  return strip;
};
const videos = (p: FakeParticipant) =>
  [...document.querySelectorAll<HTMLVideoElement>(`[data-call-identity="${p.identity}"] video`)] as HTMLVideoElement[];
/** The track on a person's one tile: its id, "none" for a tile with no picture yet, null with no video at all. */
const shown = (p: FakeParticipant) => {
  const [video, ...more] = videos(p);
  expect(more).toHaveLength(0);
  return video ? (video.dataset.track ?? "none") : null;
};

describe("a camera or a shared screen in a call", () => {
  test("already on as I join: it shows as its track arrives, and one that had arrived shows at once", async () => {
    has(joao, "camera");
    has(rui, "screen_share");
    await join();
    expect([shown(joao), shown(rui)]).toEqual(["none", "none"]);
    const camera = await says(() => room().arrives(joao, "camera"));
    const share = await says(() => room().arrives(rui, "screen_share"));
    expect([shown(joao), shown(rui)]).toEqual([camera.sid, share.sid]);
  });

  test("the room ready late: tracks that came before it is in the page's hands show once it is", async () => {
    has(joao, "camera");
    let ready: () => void = () => {};
    roomPlan.ready = new Promise<void>((ok) => {
      ready = ok;
    });
    await join();
    // The tile is drawn from what the room says while it is still connecting, its track with it.
    const camera = await says(() => room().arrives(joao, "camera"));
    expect(shown(joao)).toBe("none");
    await says(() => ready());
    expect(shown(joao)).toBe(camera.sid);
  });

  test("turned on after I joined, off and on again, and stopped: the tile follows, down to the face", async () => {
    await join();
    expect(shown(joao)).toBeNull();
    const camera = await says(() => room().turnsOn(joao, "camera"));
    expect(shown(joao)).toBe(camera.sid);
    await says(() => room().mutes(joao, "camera", true));
    expect(shown(joao)).toBeNull();
    expect(camera.attachedElements).toHaveLength(0);
    await says(() => room().mutes(joao, "camera", false));
    expect(shown(joao)).toBe(camera.sid);
    await says(() => room().stops(joao, "camera"));
    expect(shown(joao)).toBeNull();
    const again = await says(() => room().turnsOn(joao, "camera"));
    expect(shown(joao)).toBe(again.sid);
    expect(camera.attachedElements).toHaveLength(0);
  });

  test("a track replaced by another while the tile stays: the new one shows, the old one is let go", async () => {
    await join();
    const first = await says(() => room().turnsOn(joao, "camera"));
    const [video] = videos(joao);
    const second = await says(() => {
      room().stops(joao, "camera");
      return room().turnsOn(joao, "camera");
    });
    expect(videos(joao)[0]).toBe(video as HTMLVideoElement);
    expect(shown(joao)).toBe(second.sid);
    expect([first.attachedElements.length, second.attachedElements.length]).toEqual([0, 1]);
  });

  test("two shares at once, one over a camera: each on its own tile; a share that stops gives the camera back", async () => {
    has(joao, "camera", "screen_share");
    has(rui, "screen_share");
    await join();
    const camera = await says(() => room().arrives(joao, "camera"));
    const one = await says(() => room().arrives(joao, "screen_share"));
    const two = await says(() => room().arrives(rui, "screen_share"));
    expect([shown(joao), shown(rui)]).toEqual([one.sid, two.sid]);
    expect(camera.attachedElements).toHaveLength(0);
    await says(() => room().stops(joao, "screen_share"));
    expect([shown(joao), shown(rui)]).toEqual([camera.sid, two.sid]);
    // Nobody speaks meanwhile: the one who stopped sharing isn't said to be sharing until someone does.
    await says(() => room().stops(rui, "screen_share"));
    expect(shown(rui)).toBeNull();
  });

  test("my own camera and share show on my tile", async () => {
    await join();
    await click(screen().getByRole("button", { name: "Desligar câmera" }));
    const me = room().localParticipant;
    expect(shown(me)).toBe(me.getTrackPublication("camera")?.track?.sid as string);
  });

  test("the call opened from its bar, left for the small window and back: the same track on each new tile", async () => {
    has(joao, "camera");
    await join({ voice: false });
    const camera = await says(() => room().arrives(joao, "camera"));
    expect(shown(joao)).toBeNull();
    await click(within(bar()).getByRole("button", { name: "Abrir a chamada" }));
    expect(shown(joao)).toBe(camera.sid);
    const link = document.querySelector<HTMLElement>(`a[href$="/c/${GENERAL_ID}"]`);
    if (!link) throw new Error("no link to #general");
    await click(link);
    // The conversation is kept off screen, its tile without a picture: the one attached is the small window's.
    const where = () => camera.attachedElements.map((el) => Boolean(el.closest(".call-mini")));
    expect(where()).toEqual([true]);
    await click(screen().getByRole("button", { name: "Voltar para a chamada" }));
    expect(where()).toEqual([false]);
    expect(shown(joao)).toBe(camera.sid);
  });

  test("a call ringing me leaves the pictures where they are", async () => {
    has(joao, "camera");
    const app = await join();
    const camera = await says(() => room().arrives(joao, "camera"));
    let letGo = 0;
    const detach = camera.detach.bind(camera);
    camera.detach = (el) => {
      letGo++;
      return detach(el);
    };
    const socket = app.sockets.sockets.find((s) => s.url.includes("/api/ws")) ?? app.sockets.last();
    await act(async () => socket.open());
    const from = { kind: "person", id: "u-rui" };
    const event = { type: "call.ringing", callId: "call-x", channelId: GENERAL_ID, from };
    await act(async () => socket.push({ type: "event", scope: "user", event }));
    await settle(4);
    expect(screen().getByRole("dialog")).toBeTruthy();
    expect(shown(joao)).toBe(camera.sid);
    expect(letGo).toBe(0);
  });

  test("a person's sound plays from an element that goes when they do", async () => {
    has(joao, "microphone");
    has(rui, "microphone");
    await join();
    const sounds = () => document.querySelectorAll("audio[hidden]").length;
    await says(() => room().arrives(joao, "microphone"));
    await says(() => room().arrives(rui, "microphone"));
    expect(sounds()).toBe(2);
    await says(() => room().stops(joao, "microphone"));
    expect(sounds()).toBe(1);
    await click(screen().getByRole("button", { name: "Sair" }));
    expect(sounds()).toBe(0);
  });

  test("leaving lets go of every picture", async () => {
    has(joao, "camera");
    await join();
    const camera = await says(() => room().arrives(joao, "camera"));
    await click(screen().getByRole("button", { name: "Sair" }));
    expect(camera.attachedElements).toHaveLength(0);
    expect(document.querySelector(".call-stage")).toBeNull();
  });
});

describe("joining", () => {
  /** A promise and its end, for a room or a device that takes its time. */
  const later = () => {
    let ok: () => void = () => {};
    let no: (error: Error) => void = () => {};
    const wait = new Promise<void>((yes, fail) => {
      ok = yes;
      no = fail;
    });
    wait.catch(() => {});
    return { wait, ok: () => ok(), no: (error: Error) => no(error) };
  };
  const mute = () => click(screen().getByRole("button", { name: "Silenciar" }));

  test("the microphone's device opens while the room connects, and joins once it is", async () => {
    const connected = later();
    roomPlan.ready = connected.wait;
    await join();
    expect(room().asked).toEqual(["device", "connect"]);
    await says(() => connected.ok());
    expect(room().asked).toEqual(["device", "connect", "publish"]);
    // From then on it is the room's, muted and back without opening another.
    await mute();
    await mute();
    expect(room().asked.slice(3)).toEqual(["mic off", "mic on"]);
    expect(room().opened).toHaveLength(1);
  });

  test("muted while the device opens: it joins muted, never heard", async () => {
    const device = later();
    roomPlan.mic = () => device.wait;
    await join();
    await mute();
    expect(room().asked).toEqual(["device", "connect"]);
    await says(() => device.ok());
    expect(room().asked[2]).toBe("publish muted");
    expect(room().localParticipant.isMicrophoneEnabled).toBe(false);
  });

  test("a blocked microphone says so, the call goes on without it, and trying again asks the device again", async () => {
    roomPlan.mic = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
    await join();
    expect(screen().getByRole("alert").textContent).toContain("microfone");
    expect(room().asked).toEqual(["device", "connect"]);
    roomPlan.mic = undefined;
    await click(within(screen().getByRole("alert")).getAllByRole("button")[0] as HTMLElement);
    expect(room().asked.slice(2)).toEqual(["mic on", "device", "publish"]);
    expect(document.querySelector(".call-stage")).toBeTruthy();
  });

  test("leaving while the device opens lets it go once it does, and says I left, not that the call failed", async () => {
    const device = later();
    roomPlan.mic = () => device.wait;
    await join();
    await click(screen().getByRole("button", { name: "Sair" }));
    await says(() => device.ok());
    expect(room().opened.map((t) => t.stopped)).toEqual([true]);
    expect(room().asked).toEqual(["device", "connect", "disconnect"]);
    expect(screen().queryByRole("alert")).toBeNull();
    expect(screen().getByText("Você saiu da chamada.")).toBeTruthy();
  });

  test("a room that can't be reached lets go of the device opened for it", async () => {
    const connected = later();
    roomPlan.ready = connected.wait;
    await join();
    await says(() => connected.no(new Error("unreachable")));
    expect(screen().getByRole("alert")).toBeTruthy();
    expect(room().opened.map((t) => t.stopped)).toEqual([true]);
  });
});
