/**
 * Living stickers (ADR 0091): one shared loop draws every sticker on screen, about 25 times a second, and only the
 * ones in view (a picker full of them, or a long conversation, costs what is visible). With reduced motion the loop
 * stands still: each sticker is drawn once, at its still frame, and again when what it shows changes.
 */
import { canvasLoop } from "../canvas-loop";
import { motionHeld, onMotionHeld } from "../sky/engine";
import { drawSticker, STICKER_STILL_T, type StickerLook, type StickerMood } from "./stickers";

export interface LiveSticker {
  canvas: HTMLCanvasElement;
  /**
   * Read at each frame: what to draw, and the canvas's side in CSS pixels. With `end`, it plays once: `seed` is minus
   * the moment it started, and from `end` seconds in it holds that frame.
   */
  spec: () => { look: StickerLook; mood: StickerMood; size: number; seed: number; end?: number };
}

const loop = canvasLoop(drawLiveSticker, 40, false, { held: motionHeld, subscribe: onMotionHeld });
/** The loop's clock, in seconds. */
export const stickerNow = () => (typeof performance === "object" ? performance.now() : Date.now()) / 1000;

/** How many stickers the loop is drawing (tests). */
export function liveStickerCount() {
  return loop.count();
}

/** Draws one sticker now, at `t` seconds (its seed added), sizing its canvas to the screen's pixels. */
export function drawLiveSticker(sticker: LiveSticker, t: number) {
  const { canvas } = sticker;
  const { look, mood, size, seed, end } = sticker.spec();
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    return;
  }
  if (!ctx) return;
  const dpr = Math.min(2, typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1);
  const side = Math.max(1, Math.round(size * dpr));
  if (canvas.width !== side || canvas.height !== side) {
    canvas.width = side;
    canvas.height = side;
  }
  ctx.clearRect(0, 0, side, side);
  const at = end === undefined ? t + seed : Math.min(Math.max(0, t + seed), end);
  drawSticker(ctx, look, mood, loop.reduced() ? STICKER_STILL_T : at, side);
}

export const addLiveSticker = loop.add;
