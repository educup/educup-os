/**
 * Living engines: one shared loop draws every engine portrait on screen from
 * the portrait engine (portrait.js), about 11 times a second. Only visible
 * portraits are drawn; with reduced motion each one is drawn once, still (and
 * again when what it shows changes).
 */

import { canvasLoop } from "../canvas-loop";
import { type BrainAgentLook, type BrainPortraitKind, type BrainPortraitState, drawBrain } from "./portrait.js";

export interface LiveBrain {
  canvas: HTMLCanvasElement;
  /** Read each frame: what to draw. */
  look: () => { kind: BrainPortraitKind; state: BrainPortraitState; agentLook?: BrainAgentLook };
}

/** The still frame shown with reduced motion (the line half written, the code half typed). */
export const STILL_T = 1.2;

const loop = canvasLoop(drawLiveBrain, 90, true);
const now = () => (typeof performance === "object" ? performance.now() : Date.now()) / 1000;
const isDark = (el: Element) => el.closest("[data-theme]")?.getAttribute("data-theme") === "dark";

/** How many portraits the loop is drawing (tests). */
export function liveBrainCount() {
  return loop.count();
}

/** Draws one portrait now (a still frame when motion is reduced). */
export function drawLiveBrain(b: LiveBrain, t = now()) {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = b.canvas.getContext("2d");
  } catch {
    return;
  }
  if (!ctx) return;
  const { kind, state, agentLook } = b.look();
  drawBrain(ctx, kind, state, { dark: isDark(b.canvas), t: loop.reduced() ? STILL_T : t, agentLook });
}

export const addLiveBrain = loop.add;
