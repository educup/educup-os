import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

const { SETTLE_MS, gone, moves, still } = await import("../src/still");

/** Every context asked for, and what each canvas was asked to do: this DOM has no canvas of its own. */
let asked: { canvas: HTMLCanvasElement; options: unknown }[] = [];
let decoding: (() => void)[] = [];
const canvasWas = { ...Object.getOwnPropertyDescriptors(HTMLCanvasElement.prototype) };
const decodeWas = Object.getOwnPropertyDescriptor(Image.prototype, "decode");
let urls = 0;
const blobUrl = URL.createObjectURL;

beforeEach(() => {
  asked = [];
  decoding = [];
  urls = 0;
  Object.assign(HTMLCanvasElement.prototype, {
    getContext(this: HTMLCanvasElement, _kind: string, options?: unknown) {
      asked.push({ canvas: this, options });
      return { drawImage() {}, fillRect() {} };
    },
    toDataURL: () => `data:image/png;base64,${++urls}`,
  });
  Image.prototype.decode = () => new Promise<void>((ok) => decoding.push(ok));
  URL.createObjectURL = () => {
    throw new Error("asks the browser's process, and waits");
  };
});
afterEach(() => {
  Object.defineProperties(HTMLCanvasElement.prototype, canvasWas);
  if (decodeWas) Object.defineProperty(Image.prototype, "decode", decodeWas);
  URL.createObjectURL = blobUrl;
});

const place = () => document.createElement("canvas");
const draw = (canvas: HTMLCanvasElement) => {
  canvas.width = canvas.height = 36;
  canvas.getContext("2d");
};
const settled = async () => {
  await Bun.sleep(SETTLE_MS + 60);
  for (const ok of decoding.splice(0)) ok();
  await Bun.sleep(5);
};

describe("a drawing that stands still", () => {
  test("is drawn once for the places that show it, and stays drawn on each until its picture is ready", async () => {
    let drawn = 0;
    const count = (canvas: HTMLCanvasElement) => {
      drawn += 1;
      draw(canvas);
    };
    const [a, b] = [place(), place()];
    still(a, "one", count);
    still(b, "one", count);
    expect(drawn).toBe(1);
    await Bun.sleep(SETTLE_MS + 60);
    // Its picture made, not decoded yet: the canvases hold it still, so no face is ever blank.
    expect(decoding.length).toBe(1);
    expect([a.width, b.width, a.style.backgroundImage]).toEqual([36, 36, ""]);
    for (const ok of decoding.splice(0)) ok();
    await Bun.sleep(5);
    for (const canvas of [a, b]) {
      expect(canvas.style.backgroundImage).toContain("data:image/png");
      expect(canvas.width).toBe(1);
    }
    // A place that comes later shows the picture at once.
    const c = place();
    still(c, "one", count);
    expect([drawn, c.width]).toEqual([1, 1]);
    for (const canvas of [a, b, c]) gone(canvas);
  });

  test("asks for no buffer of the graphics card, whose giving back holds the page", () => {
    const a = place();
    still(a, "two", draw);
    const first = new Map<HTMLCanvasElement, unknown>();
    for (const { canvas, options } of asked) if (!first.has(canvas)) first.set(canvas, options);
    // The place, and the drawing its picture is made from (the first ask of each decides).
    expect([...first.values()].filter((o) => o !== undefined)).toEqual([
      { willReadFrequently: true },
      { willReadFrequently: true },
    ]);
    gone(a);
  });

  test("one that moves again before its picture is ready is left alone", async () => {
    const a = place();
    still(a, "three", draw);
    moves(a);
    await settled();
    expect([a.width, a.style.backgroundImage]).toEqual([36, ""]);
    gone(a);
  });
});
