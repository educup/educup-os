import { type RefObject, useEffect } from "react";

/**
 * What a video needs to start, read ahead for a finger. A mouse over a tile already has its video coming before the
 * press; a finger gives no such notice, and waited for the file's header and first moment on the press itself. So
 * once the screen is quiet, the videos on it have just those bytes read into the browser's own cache, where its player
 * finds them: one video at a time, and never on a slow connection or one that asks to save data.
 */

/** Chromium's player asks for a video by blocks of this size: a range that starts inside one is asked for again. */
const BLOCK = 32 * 1024;
/** How much of it plays before the player starts: with less it still waits for the network, with more it gains nothing. */
const MOMENT_S = 0.45;
const MOMENT_BYTES = { least: 4 * BLOCK, most: 16 * BLOCK };
/** A header past this isn't read ahead: an hour of video has one of a few MB. */
const HEADER_BYTES = 16 * BLOCK;
/** The screen is quiet once nothing has finished loading for this long. */
const QUIET_MS = 1_000;

export interface VideoToRead {
  url: string;
  size: number;
  seconds: number;
}

/** Only a finger, only Chromium (the only one known to play from what is read here), only a good connection. */
export function readsAhead(): boolean {
  if (!window.matchMedia?.("(pointer: coarse)").matches) return false;
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  return connection?.effectiveType === "4g" && connection.saveData !== true;
}

const up = (n: number) => Math.ceil(n / BLOCK) * BLOCK;
/** The first bytes to read: about `MOMENT_S` of the video, by its own rate. */
export const momentOf = ({ size, seconds }: VideoToRead) =>
  Math.min(
    size,
    up(Math.min(MOMENT_BYTES.most, Math.max(MOMENT_BYTES.least, seconds > 0 ? (size / seconds) * MOMENT_S : 0))),
  );

/**
 * What is still to read once the first `start` bytes are here: an MP4's header where it stands (often at the file's
 * very end), or, with the header first, the moment that follows it. Nothing for a WebM, which has its header first and
 * short, nor for a header too long to be worth it.
 */
export function restToRead(start: Uint8Array, size: number, moment: number): [number, number] | null {
  const view = new DataView(start.buffer, start.byteOffset, start.byteLength);
  let at = 0;
  for (let i = 0; i < 16 && at + 16 <= start.length; i++) {
    const type = String.fromCharCode(...start.subarray(at + 4, at + 8));
    if (i === 0 && type !== "ftyp") return null;
    const short = view.getUint32(at);
    const length = short === 1 ? Number(view.getBigUint64(at + 8)) : short || size - at;
    if (length < 8) return null;
    if (type === "moov") {
      const end = Math.min(size, up(at + length + moment));
      return length <= HEADER_BYTES && end > start.length ? [start.length, end] : null;
    }
    at += length;
  }
  // Past what was read, right after the video's own bytes: the header, with what little else ends the file.
  const from = Math.floor(at / BLOCK) * BLOCK;
  return at < size && size - at <= HEADER_BYTES && size > start.length ? [Math.max(from, start.length), size] : null;
}

async function part(url: string, from: number, to: number, signal: AbortSignal) {
  const res = await fetch(url, {
    headers: { Range: `bytes=${from}-${to - 1}` },
    signal,
    priority: "low",
  });
  // The whole file isn't what was asked: it stops there.
  if (res.status !== 206) {
    await res.body?.cancel();
    return null;
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function readHead(video: VideoToRead, signal: AbortSignal) {
  const moment = momentOf(video);
  const start = await part(video.url, 0, moment, signal);
  const rest = start && restToRead(start, video.size, moment);
  if (rest) await part(video.url, rest[0], rest[1], signal);
}

let lastLoaded = 0;
let watching = false;
/** Waits until nothing has finished loading for a while and the page has nothing to do. */
async function quiet(signal: AbortSignal) {
  if (!watching && typeof PerformanceObserver === "function") {
    watching = true;
    new PerformanceObserver(() => {
      lastLoaded = performance.now();
    }).observe({ type: "resource" });
  }
  const from = performance.now();
  for (;;) {
    const left = Math.max(from, lastLoaded) + QUIET_MS - performance.now();
    if (signal.aborted) return;
    if (left <= 0) break;
    await new Promise((go) => setTimeout(go, left));
  }
  await new Promise<void>((go) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => go(), { timeout: QUIET_MS });
    else go();
  });
}

interface Turn {
  video: VideoToRead;
  signal: AbortSignal;
}
const line: Turn[] = [];
const read = new Set<string>();
let busy = false;
async function readNext() {
  if (busy) return;
  busy = true;
  try {
    for (let next = line.shift(); next; next = line.shift()) {
      const { video, signal } = next;
      await quiet(signal);
      if (signal.aborted || read.has(video.url) || document.visibilityState === "hidden" || !readsAhead()) continue;
      try {
        await readHead(video, signal);
        read.add(video.url);
      } catch {
        // Scrolled away, pressed, or the network: the press reads it, as ever.
      }
    }
  } finally {
    busy = false;
  }
}

/** Reads `video`'s first bytes ahead while `ref`'s element is on screen, until it is touched. Null: nothing to read. */
export function useHeadReadAhead(ref: RefObject<HTMLElement | null>, video: VideoToRead | null) {
  const { url, size, seconds } = video ?? { url: null, size: 0, seconds: 0 };
  useEffect(() => {
    const el = ref.current;
    if (!el || !url || read.has(url) || typeof IntersectionObserver !== "function" || !readsAhead()) return;
    let turn: AbortController | null = null;
    const stop = () => {
      turn?.abort();
      turn = null;
    };
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return stop();
        if (turn || read.has(url)) return;
        turn = new AbortController();
        line.push({ video: { url, size, seconds }, signal: turn.signal });
        void readNext();
      },
      { threshold: 0.5 },
    );
    seen.observe(el);
    // Pressed: the player asks for the same bytes now, and nothing else may be ahead of it.
    el.addEventListener("pointerdown", stop, { passive: true });
    return () => {
      seen.disconnect();
      el.removeEventListener("pointerdown", stop);
      stop();
    };
  }, [ref, url, size, seconds]);
}
