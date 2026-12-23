import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { domWindow, setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { useRef } = await import("react");
const { momentOf, restToRead, useHeadReadAhead } = await import("@/lib/video-head");

const K = 1024;
const box = (type: string, length: number) => {
  const bytes = new Uint8Array(length);
  new DataView(bytes.buffer).setUint32(0, length);
  bytes.set(new TextEncoder().encode(type), 4);
  return bytes;
};
/** A file of these boxes, and what a read of its first `n` bytes gives. */
const file = (...boxes: [string, number][]) => new Uint8Array(Buffer.concat(boxes.map(([t, n]) => box(t, n))));

describe("which bytes start a video", () => {
  test("about half a second of it by its own rate, in whole blocks, never too little nor too much", () => {
    // 5 Mbit/s, 17 Mbit/s, a slideshow, a length nobody knows, a file smaller than that.
    expect(momentOf({ url: "", size: 3_750_000, seconds: 6 })).toBe(288 * K);
    expect(momentOf({ url: "", size: 170_000_000, seconds: 80 })).toBe(512 * K);
    expect(momentOf({ url: "", size: 1_000_000, seconds: 600 })).toBe(128 * K);
    expect(momentOf({ url: "", size: 9_000_000, seconds: 0 })).toBe(128 * K);
    expect(momentOf({ url: "", size: 50_000, seconds: 6 })).toBe(50_000);
  });

  test("the header at the end is read from its block's start to the file's end", () => {
    const whole = file(["ftyp", 32], ["free", 8], ["mdat", 3_000_000], ["moov", 6_000]);
    const [from, to] = restToRead(whole.subarray(0, 256 * K), whole.length, 256 * K) ?? [0, 0];
    expect(from % (32 * K)).toBe(0);
    expect(from).toBeLessThanOrEqual(3_000_040);
    expect(from).toBeGreaterThan(3_000_040 - 32 * K);
    expect(to).toBe(whole.length);
  });

  test("a header first moves the moment after it; one already read whole needs nothing more", () => {
    const front = file(["ftyp", 32], ["moov", 100 * K], ["mdat", 3_000_000]);
    expect(restToRead(front.subarray(0, 128 * K), front.length, 128 * K)).toEqual([128 * K, 256 * K]);
    const small = file(["ftyp", 32], ["moov", 100], ["mdat", 60_000]);
    expect(restToRead(small, small.length, 128 * K)).toBeNull();
  });

  test("nothing for a header too long, a file that isn't an MP4, or one that makes no sense", () => {
    const long = file(["ftyp", 32], ["mdat", 1_000_000], ["moov", 3_000_000]);
    expect(restToRead(long.subarray(0, 128 * K), long.length, 128 * K)).toBeNull();
    const longFirst = file(["ftyp", 32], ["moov", 3_000_000], ["mdat", 1_000_000]);
    expect(restToRead(longFirst.subarray(0, 128 * K), longFirst.length, 128 * K)).toBeNull();
    expect(restToRead(new Uint8Array(128 * K).fill(0x1a), 9_000_000, 128 * K)).toBeNull();
    // A box that says it is shorter than its own head.
    const broken = file(["ftyp", 32], ["mdat", 64]);
    new DataView(broken.buffer).setUint32(32, 4);
    expect(restToRead(broken, 9_000_000, 128 * K)).toBeNull();
    expect(restToRead(new Uint8Array(3), 3, 128 * K)).toBeNull();
  });
});

describe("read ahead for a finger", () => {
  const real = {
    fetch: globalThis.fetch,
    observer: globalThis.IntersectionObserver,
    media: domWindow().matchMedia,
  };
  let seen: { target: Element; tell: (on: boolean) => void }[] = [];
  let asked: { url: string; range: string; signal: AbortSignal; answer: () => void }[] = [];
  let coarse = true;
  const connection = { effectiveType: "4g", saveData: false };
  beforeEach(() => {
    seen = [];
    asked = [];
    coarse = true;
    Object.assign(connection, { effectiveType: "4g", saveData: false });
    Object.defineProperty(navigator, "connection", { configurable: true, value: connection });
    domWindow().matchMedia = ((query: string) => ({ matches: coarse && query === "(pointer: coarse)" })) as never;
    globalThis.IntersectionObserver = class {
      constructor(private readonly answer: IntersectionObserverCallback) {}
      observe(target: Element) {
        seen.push({
          target,
          tell: (on) => this.answer([{ isIntersecting: on, target } as IntersectionObserverEntry], this as never),
        });
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    const start = file(["ftyp", 32], ["mdat", 2_000_000], ["moov", 5_000]);
    globalThis.fetch = ((url: string, init: RequestInit) =>
      new Promise<Response>((done, fail) => {
        const range = new Headers(init.headers).get("range") ?? "";
        const signal = init.signal as AbortSignal;
        signal.addEventListener("abort", () => fail(new Error("aborted")));
        const [, from = 0, to = 0] = (/(\d+)-(\d+)/.exec(range) ?? []).map(Number);
        asked.push({
          url,
          range,
          signal,
          answer: () => done(new Response(start.slice(from, to + 1), { status: 206 })),
        });
      })) as typeof fetch;
  });
  afterEach(() => {
    cleanup();
    globalThis.fetch = real.fetch;
    globalThis.IntersectionObserver = real.observer;
    domWindow().matchMedia = real.media;
    Reflect.deleteProperty(navigator, "connection");
  });

  function Tile({ url }: { url: string | null }) {
    const ref = useRef<HTMLDivElement>(null);
    useHeadReadAhead(ref, url ? { url, size: 2_005_032, seconds: 10 } : null);
    return <div ref={ref} />;
  }
  /** Past the screen's quiet second. */
  const settle = () => act(() => Bun.sleep(1_150));

  test("once the screen is quiet, one video at a time: its first moment, then its header", async () => {
    render([<Tile key="a" url="/one" />, <Tile key="b" url="/two" />, <Tile key="c" url={null} />]);
    expect(seen).toHaveLength(2);
    for (const tile of seen) tile.tell(true);
    expect(asked).toHaveLength(0);
    await settle();
    expect(asked.map((a) => [a.url, a.range])).toEqual([["/one", `bytes=0-${128 * K - 1}`]]);
    await act(async () => asked[0]?.answer());
    expect(asked.map((a) => a.url)).toEqual(["/one", "/one"]);
    expect(asked[1]?.range).toBe(`bytes=${61 * 32 * K}-2005031`);
    await act(async () => asked[1]?.answer());
    await settle();
    expect(asked.at(-1)?.url).toBe("/two");
    // The first again, on another message: it is in the browser's cache.
    render(<Tile url="/one" />);
    expect(seen).toHaveLength(2);
  });

  test("one scrolled away or pressed stops at once", async () => {
    for (const [url, leave] of [
      ["/away", () => seen.at(-1)?.tell(false)],
      ["/pressed", () => fireEvent.pointerDown(seen.at(-1)?.target as Element)],
    ] as const) {
      render(<Tile url={url} />);
      seen.at(-1)?.tell(true);
      await settle();
      expect(asked.at(-1)?.url).toBe(url);
      expect(asked.at(-1)?.signal.aborted).toBe(false);
      await act(async () => leave());
      expect(asked.at(-1)?.signal.aborted).toBe(true);
    }
  });

  test("never with a mouse, on a slow connection, one that saves data, or a browser that doesn't say", async () => {
    const reasons: (() => void)[] = [
      () => {
        coarse = false;
      },
      () => {
        connection.saveData = true;
      },
      () => {
        connection.effectiveType = "3g";
      },
      () => Reflect.deleteProperty(navigator, "connection"),
    ];
    for (const [i, reason] of reasons.entries()) {
      coarse = true;
      Object.assign(connection, { effectiveType: "4g", saveData: false });
      reason();
      render(<Tile url={`/no-${i}`} />);
    }
    expect(seen).toHaveLength(0);
  });
});
