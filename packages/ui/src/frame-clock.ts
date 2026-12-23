/**
 * One clock for everything the kit draws on its own (skies, agents, stickers, pixel marks). Each says when it draws
 * next (`drawAt`), and the page is woken for that and nothing else: a timer sleeps until just before, then one frame
 * draws whatever is due, together. Asking for every frame of the screen instead kept an app nobody touched busy sixty
 * times a second, to draw on one in two or one in fifteen.
 */
type Draw = (now: number) => void;

const queue = new Map<Draw, number>();
/** The sleep ends this long before a drawing is due, so its frame is never the one after. */
const LEAD_MS = 6;
/** What is due this soon after a frame starts draws in it. */
const SLACK_MS = 4;

let timer: ReturnType<typeof setTimeout> | undefined;
/** What the sleep or the frame asked for is for: that frame draws it, however little early. */
let wakesAt = 0;
let frame: number | undefined;
let drawing = false;

/** The timer the clock sleeps on (tests run it by hand). */
export const sleeper = {
  set: (wake: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(wake, ms),
  clear: (id: ReturnType<typeof setTimeout> | undefined) => clearTimeout(id),
};

export const clockNow = () => (typeof performance === "object" ? performance.now() : Date.now());

const hasFrames = () => typeof requestAnimationFrame === "function";

/** Draws `draw` in the first frame at or after `due` (on `performance.now()`'s clock), once. Asked again, the last wins. */
export function drawAt(draw: Draw, due: number) {
  queue.set(draw, due);
  arm();
}

/** `draw` has nothing to draw any more. With nothing else due the page sleeps. */
export function dropDraw(draw: Draw) {
  if (queue.delete(draw)) arm();
}

function sleepOff() {
  sleeper.clear(timer);
  timer = undefined;
}

function arm() {
  if (drawing) return;
  if (!queue.size) {
    sleepOff();
    if (frame !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
    frame = undefined;
    return;
  }
  // The frame asked for arms the clock again once it has drawn.
  if (frame !== undefined) return;
  let next = Number.POSITIVE_INFINITY;
  for (const due of queue.values()) if (due < next) next = due;
  const wait = next - clockNow() - LEAD_MS;
  if (wait > 1) {
    if (timer !== undefined && wakesAt <= next) return;
    sleepOff();
    wakesAt = next;
    timer = sleeper.set(() => {
      timer = undefined;
      if (hasFrames()) frame = requestAnimationFrame(run);
      else run(clockNow());
    }, wait);
    return;
  }
  sleepOff();
  wakesAt = next;
  if (hasFrames()) frame = requestAnimationFrame(run);
  else timer = sleeper.set(() => run(clockNow()), Math.max(0, next - clockNow()));
}

function run(started: number) {
  const now = Math.max(started, wakesAt);
  frame = undefined;
  timer = undefined;
  drawing = true;
  try {
    for (const [draw, due] of [...queue]) {
      // One before it may have dropped it, or asked for another time.
      if (due > now + SLACK_MS || queue.get(draw) !== due) continue;
      queue.delete(draw);
      draw(now);
    }
  } finally {
    drawing = false;
    arm();
  }
}
