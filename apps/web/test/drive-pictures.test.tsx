import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

const { act, cleanup, fireEvent, waitFor } = await import("@testing-library/react");
const { createFakeApi, ORG_ID, seedState } = await import("./fake-api");
const { videoFacts } = await import("./fakes/artifacts");
const { renderApp, screen, settle } = await import("./render");

/**
 * The Drive's cards draw an uploaded picture from the server's small copy and what the list says of it: never the photo
 * as it was taken, and no request for its details.
 */

const nativeObserver = globalThis.IntersectionObserver;
afterEach(() => {
  cleanup();
  globalThis.IntersectionObserver = nativeObserver;
});

/** Every card on screen at once (happy-dom's observer never answers). */
function everythingInView() {
  globalThis.IntersectionObserver = class {
    constructor(readonly answer: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => this.answer([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never));
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
}

const cardOf = async (title: string) =>
  waitFor(() => {
    const card = screen().getByRole("button", { name: title }).closest<HTMLElement>(".drive-card");
    if (!card) throw new Error(`no card for ${title}`);
    return card;
  });

test("a picture's card shows its small copy; the file itself only when the server can't make one", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const photo = await api.artifacts.upload(
    ORG_ID,
    new File([new Uint8Array([1])], "praia.jpg", { type: "image/jpeg" }),
  );
  const asked = (method: string) => state.calls.filter((c) => c.method === method && c.args.includes(photo.id)).length;
  everythingInView();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  const card = await cardOf("praia.jpg");
  const picture = () => card.querySelector<HTMLImageElement>(".drive-pv img");
  expect(picture()?.getAttribute("src")).toBe(api.artifacts.thumbUrl(ORG_ID, photo.id, { version: 1, width: 480 }));
  expect(picture()?.getAttribute("decoding")).toBe("async");
  expect(asked("artifacts.get")).toBe(0);
  expect(asked("artifacts.fileBlob")).toBe(0);

  await act(async () => fireEvent.error(picture() as HTMLImageElement));
  await waitFor(() => expect(picture()?.getAttribute("src")).toStartWith("blob:"));
  expect(asked("artifacts.fileBlob")).toBe(1);
});

test("a text's card still asks for its details, whose first lines it shows", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  await api.artifacts.upload(ORG_ID, new File(["primeira linha"], "notas.txt", { type: "text/plain" }));
  everythingInView();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  const card = await cardOf("notas.txt");
  await waitFor(() => expect(card.textContent).toContain("primeira linha"));
});

test("videos are read two at a time, and one that drew its frame makes room for the next", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  for (const n of [1, 2, 3, 4])
    await api.artifacts.upload(ORG_ID, new File([new Uint8Array([n])], `clipe-${n}.mp4`, { type: "video/mp4" }));
  everythingInView();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  const videos = () => [...document.querySelectorAll<HTMLVideoElement>(".drive-card video")];
  await waitFor(() => expect(videos()).toHaveLength(2));
  const [first] = videos();
  if (!first) throw new Error("no video");
  Object.defineProperty(first, "readyState", { configurable: true, get: () => 2 });
  await act(async () => first.dispatchEvent(new Event("seeked")));
  await waitFor(() => expect(videos()).toHaveLength(3));
  // One gone from the page makes room as well.
  cleanup();
  await renderApp(`/org/${ORG_ID}/drive`, { api });
  await settle(6);
  await waitFor(() => expect(videos()).toHaveLength(2));
});

/** A browser that says of its videos what `plays` says, and draws no still itself. */
function canPlay(plays: (type: string) => string) {
  const real = HTMLVideoElement.prototype.canPlayType;
  HTMLVideoElement.prototype.canPlayType = plays as typeof real;
  return () => {
    HTMLVideoElement.prototype.canPlayType = real;
  };
}
const video = { durationMs: 42_000, start: true as const, cover: true as const, codec: "avc1.64001f" };

test("a video whose frame is kept shows it and its length, with nothing read of the video", async () => {
  const undo = canPlay((type) => (type.includes("avc1") ? "probably" : ""));
  try {
    const state = seedState();
    const api = createFakeApi(state);
    const put = async (name: string, facts: typeof video) => {
      const file = await api.artifacts.upload(ORG_ID, new File([new Uint8Array([1])], name, { type: "video/mp4" }));
      videoFacts.set(file.id, facts);
      return file;
    };
    const clip = await put("demo.mp4", video);
    await put("iphone.mp4", { ...video, codec: "hvc1.2.4.L120.B0" });
    everythingInView();
    await renderApp(`/org/${ORG_ID}/drive`, { api });
    await settle(6);
    const card = await cardOf("demo.mp4");
    const picture = card.querySelector<HTMLImageElement>("img.drive-pv__video");
    expect(picture?.getAttribute("src")).toBe(api.artifacts.stillUrl(ORG_ID, clip.id, { version: 1, of: "cover" }));
    expect(card.querySelector("video")).toBeNull();
    expect(card.querySelector(".drive-pv__tag")?.textContent).toBe("0:42");
    // Its type's tile until the picture is there, as before.
    expect(picture?.hasAttribute("data-drawn")).toBe(false);
    await act(async () => fireEvent.load(picture as HTMLImageElement));
    expect(picture?.hasAttribute("data-drawn")).toBe(true);
    // One this browser may not play is found out from the video itself, as before.
    const other = await cardOf("iphone.mp4");
    await waitFor(() => expect(other.querySelector("video")).toBeTruthy());
    // The picture gone from the server: the video, as before.
    await act(async () => fireEvent.error(picture as HTMLImageElement));
    await waitFor(() => expect(card.querySelector("video")).toBeTruthy());
  } finally {
    undo();
    videoFacts.clear();
  }
});
