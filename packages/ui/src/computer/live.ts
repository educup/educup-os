/**
 * Living computers: one shared loop draws every computer portrait on screen
 * from the portrait engine (portrait.js), about 11 times a second. Only
 * visible portraits are drawn; with reduced motion each one is drawn once,
 * still (and again when its kind or state changes).
 */

import { canvasLoop } from "../canvas-loop";
import { COMPUTER_ART, type ComputerState, drawComputer, type PortraitKind } from "./portrait.js";

export interface LiveComputer {
  canvas: HTMLCanvasElement;
  /** Read each frame: what to draw. */
  look: () => { kind: PortraitKind; state: ComputerState };
}

const loop = canvasLoop(drawLiveComputer, 90, true);
const now = () => (typeof performance === "object" ? performance.now() : Date.now()) / 1000;
const isDark = (el: Element) => el.closest("[data-theme]")?.getAttribute("data-theme") === "dark";

/** How many portraits the loop is drawing (tests). */
export function liveComputerCount() {
  return loop.count();
}

/** Draws one portrait now (`t` 0 when motion is reduced: a still frame). */
export function drawLiveComputer(c: LiveComputer, t = now()) {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = c.canvas.getContext("2d");
  } catch {
    return;
  }
  if (!ctx) return;
  const { kind, state } = c.look();
  // The canvas is as wide as the kind's art: the grid's first drawn column lands on its left edge.
  ctx.setTransform(1, 0, 0, 1, -COMPUTER_ART[kind][0], 0);
  drawComputer(ctx, kind, state, { dark: isDark(c.canvas), t: loop.reduced() ? 0 : t });
}

export const addLiveComputer = loop.add;
