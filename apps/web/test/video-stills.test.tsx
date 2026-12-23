import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

const { act, cleanup, waitFor } = await import("@testing-library/react");
const { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } = await import("./fake-api");
const { videoFacts } = await import("./fakes/artifacts");
const { renderApp, settle } = await import("./render");
const { playsVideo, lengthMs } = await import("@/lib/video-stills");

/**
 * A video on a message shows its first frame from the picture the server keeps, and reads the video only when there is
 * none; the first browser to read one gives its frame for everyone after.
 */

const nativeObserver = globalThis.IntersectionObserver;
const realPlays = HTMLVideoElement.prototype.canPlayType;
afterEach(() => {
  cleanup();
  videoFacts.clear();
  globalThis.IntersectionObserver = nativeObserver;
  HTMLVideoElement.prototype.canPlayType = realPlays;
});
const plays = (known: string) => {
  HTMLVideoElement.prototype.canPlayType = ((type: string) => (type.includes(known) ? "probably" : "")) as never;
};

async function channelWith(facts?: { durationMs: number; start?: true; codec?: string }) {
  globalThis.IntersectionObserver = class {
    constructor(readonly answer: IntersectionObserverCallback) {}
    observe(target: Element) {
      // The video's box alone: what else watches the screen here reads more of an entry than this.
      if (target.classList.contains("ac-video"))
        queueMicrotask(() =>
          this.answer([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never),
        );
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  const state = seedState();
  const api = createFakeApi(state);
  const clip = await api.artifacts.upload(ORG_ID, new File([new Uint8Array([1])], "demo.mp4", { type: "video/mp4" }));
  if (facts) videoFacts.set(clip.id, facts);
  state.messages.push({
    id: "m-clip",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "O vídeo do lançamento.",
    mentionedAgentIds: [],
    agentRunId: "r-clip",
    meta: {
      artifacts: [{ id: clip.id, version: 1, title: "demo.mp4", name: "demo.mp4", contentType: "video/mp4", size: 1 }],
    },
    createdAt: new Date().toISOString(),
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const video = () => document.querySelector<HTMLVideoElement>(".ac-video--tile video");
  await waitFor(() => expect(video()?.hasAttribute("src")).toBe(true));
  return { state, api, clip, video };
}

test("its tile draws the kept frame and its length, and leaves the video alone", async () => {
  plays("avc1");
  const { api, clip, video } = await channelWith({ durationMs: 61_000, start: true, codec: "avc1.64001f" });
  expect(video()?.getAttribute("poster")).toBe(api.artifacts.stillUrl(ORG_ID, clip.id, { version: 1, of: "start" }));
  expect(video()?.getAttribute("preload")).toBe("none");
  expect(document.querySelector(".ac-video__length")?.textContent).toBe("1:01");
});

test("one this browser may not play, or with no frame kept, is read as before", async () => {
  plays("avc1");
  const other = await channelWith({ durationMs: 61_000, start: true, codec: "hvc1.1.6.L120.B0" });
  expect(other.video()?.hasAttribute("poster")).toBe(false);
  expect(other.video()?.getAttribute("preload")).toBe("metadata");
  cleanup();
  const none = await channelWith();
  expect(none.video()?.getAttribute("preload")).toBe("metadata");
});

test("the first Chromium to read one gives its frame, once", async () => {
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value: {} });
  const real = document.createElement.bind(document);
  document.createElement = ((name: string) => {
    const el = real(name);
    if (name === "canvas")
      Object.assign(el, {
        getContext: () => ({ drawImage() {} }),
        toBlob: (made: (b: Blob) => void) => made(new Blob(["frame"], { type: "image/webp" })),
      });
    return el;
  }) as typeof document.createElement;
  try {
    const { state, clip, video } = await channelWith();
    const v = video() as HTMLVideoElement;
    for (const [name, value] of Object.entries({ videoWidth: 1280, videoHeight: 720, duration: 6.4999 }))
      Object.defineProperty(v, name, { configurable: true, value });
    await act(async () => v.dispatchEvent(new Event("loadeddata")));
    await act(async () => v.dispatchEvent(new Event("loadeddata")));
    await settle(3);
    const given = state.calls.filter((c) => c.method === "artifacts.setStills");
    expect(given.map((c) => c.args)).toEqual([[ORG_ID, clip.id, 1, { start: btoa("frame"), durationMs: 6499 }]]);
  } finally {
    document.createElement = real;
    Reflect.deleteProperty(navigator, "userAgentData");
  }
});

test("what this browser plays, by the codec named; a length never says a second more", () => {
  plays('video/mp4; codecs="hvc1');
  expect(playsVideo("video/quicktime", { codec: "hvc1.1.6.L120.B0" })).toBe(true);
  expect(playsVideo("video/mp4", { codec: "avc1.64001f" })).toBe(false);
  expect(playsVideo("video/mp4", {})).toBe(false);
  plays("video/webm");
  expect(playsVideo("video/webm;codecs=vp9", {})).toBe(true);
  expect([6, 5.9996, Number.NaN, Number.POSITIVE_INFINITY].map(lengthMs)).toEqual([6000, 5999, 0, 0]);
});
