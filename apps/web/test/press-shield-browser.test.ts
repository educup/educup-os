import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "../../../scripts/geometry/check";

/*
 * The page under a modal menu (`shieldPresses`) against the browser's own `pointer-events: none` on <body>, in Chrome:
 * the same page twice, one with the shield, and the pointer over every part of both. Whatever answers in one answers in
 * the other, blocked and free.
 */

let chrome: string | null = null;
try {
  chrome = findChrome();
} catch {
  // No Chrome on this machine: CI's has one.
}

const LAYERS = join(import.meta.dir, "../../../packages/ui/src/styles/layers.css");

const page = (css: string, script: string) => `<!doctype html><html><head><style>${css}
  * { margin: 0 }
  .at { position: absolute; width: 80px; height: 30px }
  .bar { pointer-events: auto }
  .off { pointer-events: none }
</style></head><body>
<div id="root" style="height: 100%">
  <button id="plain" class="at" style="top: 0; left: 0">plain</button>
  <svg id="drawing" class="at" style="top: 0; left: 100px"><rect id="shape" width="80" height="30" /></svg>
  <div id="bar" class="at bar" style="top: 40px; left: 0"><button id="own" style="width: 40px; height: 30px">own</button></div>
  <div id="silent" class="at off" style="top: 40px; left: 100px">silent</div>
  <div id="docked" class="at" style="top: 80px; left: 0; position: fixed; z-index: 50">docked</div>
  <div id="sheet" class="at" style="top: 80px; left: 100px; z-index: 49; position: fixed">sheet</div>
</div>
<div id="toast" class="at bar" style="top: 120px; left: 0; position: fixed; z-index: 60">toast</div>
<div id="window" class="at bar" style="top: 0; left: 200px; position: fixed; z-index: 70">window</div>
<script>
  window.block = () => {
    const menu = document.createElement("div");
    menu.id = "menu";
    menu.className = "at";
    menu.style.cssText = "top: 80px; left: 40px; position: fixed; z-index: 50; pointer-events: auto";
    document.body.append(menu);
    document.body.style.pointerEvents = "none";
  };
  window.free = () => {
    document.getElementById("menu").remove();
    document.body.style.pointerEvents = "";
  };
  window.pressed = [];
  addEventListener("pointerdown", (e) => pressed.push(e.target.closest("#root > *, body > :not(#root)")?.id ?? "page"), true);
</script><script>${script}</script></body></html>`;

/** In every part, where two overlap, and beside them all. */
const POINTS = [
  [10, 15],
  [110, 15],
  [210, 15],
  [10, 55],
  [60, 55],
  [110, 55],
  [10, 95],
  [60, 95],
  [90, 95],
  [170, 95],
  [10, 135],
  [250, 170],
] as const;

test.skipIf(!chrome)(
  "under a menu the page answers exactly as when <body> blocks it: nothing but what asks for the pointer itself",
  async () => {
    const work = mkdtempSync(join(tmpdir(), "presses-"));
    const entry = join(work, "entry.ts");
    writeFileSync(
      entry,
      `import { shieldPresses } from ${JSON.stringify(join(import.meta.dir, "../../../packages/ui/src/press-shield.ts"))}; shieldPresses(document.getElementById("root"));`,
    );
    const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife" });
    const script = await (built.outputs[0] as Blob).text();
    const browser = await launch(chrome as string, join(work, "chrome"));
    try {
      const open = async (html: string) => {
        const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
        const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        const send = (method: string, params: object) =>
          browser.send<{ result: { value: unknown } }>(method, params, sessionId);
        const run = async <T>(expression: string) =>
          (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value as T;
        await send("Emulation.setDeviceMetricsOverride", {
          width: 320,
          height: 200,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await run(`document.open(); document.write(${JSON.stringify(html)}); document.close()`);
        const mouse = (type: string, x: number, y: number) =>
          send("Input.dispatchMouseEvent", {
            type,
            x,
            y,
            button: type === "mouseMoved" ? "none" : "left",
            clickCount: 1,
          });
        const front = () => send("Page.bringToFront", {});
        /** The pointer over every part, then a press there: what is hovered, and what the press reached. */
        const sweep = async () => {
          await front();
          const seen: string[] = [];
          for (const [x, y] of POINTS) {
            await mouse("mouseMoved", x, y);
            await mouse("mousePressed", x, y);
            await mouse("mouseReleased", x, y);
            const got = await run<string>(
              `[document.querySelector("#root > :hover, body > :hover:not(#root)")?.id ?? "page", pressed.splice(0).join()].join(" ")`,
            );
            seen.push(`${x},${y} ${got}`);
          }
          return seen;
        };
        return { front, mouse, run, sweep };
      };
      const layers = await Bun.file(LAYERS).text();
      const plain = await open(page(layers, ""));
      const shielded = await open(page(layers, script));
      const both = async (step: string) => {
        await plain.run(step);
        await shielded.run(step);
      };
      const same = async () => {
        const [expected, got] = [await plain.sweep(), await shielded.sweep()];
        expect(got).toEqual(expected);
        return new Set(got.map((line) => line.split(" ")[2]));
      };
      expect([...(await same())].sort()).toEqual(
        ["page", "plain", "drawing", "bar", "docked", "sheet", "toast", "window"].sort(),
      );
      await both("block()");
      expect([...(await same())].sort()).toEqual(["page", "bar", "menu", "toast", "window"].sort());
      await both("free()");
      expect(await same()).toContain("plain");

      // Opened from a control of its own that the pointer rests on: that one never loses it.
      for (const { front, mouse, run } of [plain, shielded]) {
        await front();
        await mouse("mouseMoved", 10, 55);
        await run("block()");
        await Bun.sleep(150);
        expect(await run<boolean>("document.getElementById('own').matches(':hover')")).toBe(true);
      }

      // What the shield is for: blocking the page changes nothing in it.
      expect(await shielded.run("getComputedStyle(document.getElementById('plain')).pointerEvents !== 'none'")).toBe(
        true,
      );
    } finally {
      browser.close(9);
      rmSync(work, { recursive: true, force: true });
    }
  },
  30_000,
);
