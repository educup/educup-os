import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "../../../scripts/geometry/check";

/*
 * Still drawings as shared pictures (`still`, packages/ui) in Chrome, by the frames it shows: a place never stands
 * empty for one, whether its drawing is new, becomes a picture, moves or goes still again, and at rest none is a layer.
 */

let chrome: string | null = null;
try {
  chrome = findChrome();
} catch {
  // No Chrome on this machine: CI's has one.
}

/** Places of 20px in a row, green once drawn; the mark on the right turns blue in the same task as each step. */
const ENTRY = `
import { gone, moves, still } from ${JSON.stringify(join(import.meta.dir, "../../../packages/ui/src/still.ts"))};
const drawn = [];
const paint = (key) => (canvas) => {
  canvas.width = canvas.height = 20;
  const g = canvas.getContext("2d");
  g.fillStyle = "#00ff00";
  g.fillRect(0, 0, 20, 20);
  drawn.push(key);
};
const row = document.getElementById("row");
Object.assign(window, {
  drawn,
  add(n, key) {
    for (let i = 0; i < n; i++) {
      const box = document.createElement("span");
      box.className = "box";
      const canvas = document.createElement("canvas");
      box.append(canvas);
      row.append(box);
      still(canvas, key, paint(key));
    }
  },
  move(i) {
    const own = row.children[i].querySelector("canvas");
    let left = 20;
    const frame = () => {
      moves(own);
      paint("moving")(own);
      if (--left) requestAnimationFrame(frame);
    };
    frame();
  },
  rest(i, key) { still(row.children[i].querySelector("canvas"), key, paint(key)); },
  leave(i) { const box = row.children[i]; gone(box.querySelector("canvas")); box.remove(); },
  mark() { document.getElementById("mark").style.background = "#0000ff"; },
});
document.documentElement.dataset.ready = "";
`;
const PAGE = `<!doctype html><html><head><style>
  body { margin: 0; background: #fff } #row { display: flex; height: 20px }
  .box { position: relative; width: 20px; height: 20px } canvas { position: absolute; width: 100%; height: 100%; background-size: 100% 100% }
  #mark { position: absolute; top: 40px; width: 20px; height: 20px }
</style></head><body><div id="row"></div><div id="mark"></div><script src="still.js"></script></body></html>`;

test.skipIf(!chrome)(
  "a still drawing is drawn once for all its places, shows in every frame and holds no layer until it moves",
  async () => {
    const work = mkdtempSync(join(tmpdir(), "still-"));
    writeFileSync(join(work, "entry.ts"), ENTRY);
    const built = await Bun.build({ entrypoints: [join(work, "entry.ts")], target: "browser", format: "iife" });
    writeFileSync(join(work, "still.js"), await (built.outputs[0] as Blob).text());
    writeFileSync(join(work, "page.html"), PAGE);
    const browser = await launch(chrome as string, join(work, "chrome"));
    try {
      const open = async (url: string) => {
        const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url });
        const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        const send = <T>(method: string, params: object = {}) => browser.send<T>(method, params, sessionId);
        const run = async <T>(expression: string) => {
          const r = await send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
            "Runtime.evaluate",
            { expression, returnByValue: true, awaitPromise: true },
          );
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
          return r.result.value;
        };
        return { send, run, sessionId };
      };
      const reader = await open("about:blank");
      const page = await open(`file://${join(work, "page.html")}`);
      const { send, run } = page;
      for (let i = 0; i < 100 && !(await run("document.documentElement?.dataset.ready === ''")); i++)
        await Bun.sleep(50);
      await send("Emulation.setDeviceMetricsOverride", { width: 200, height: 80, deviceScaleFactor: 1, mobile: false });
      await send("Page.bringToFront");
      await send("Page.enable");
      let frames: string[] = [];
      browser.on("Page.screencastFrame", (p, session) => {
        if (session !== page.sessionId) return;
        frames.push(p.data as string);
        void send("Page.screencastFrameAck", { sessionId: p.sessionId });
      });
      let layers: { layerId: string }[] = [];
      browser.on("LayerTree.layerTreeDidChange", (p, session) => {
        if (session === page.sessionId && p.layers) layers = p.layers as typeof layers;
      });
      await send("LayerTree.enable");
      const layersNow = async () => {
        const why = await Promise.all(
          layers.map(({ layerId }) =>
            send<{ compositingReasonIds: string[] }>("LayerTree.compositingReasons", { layerId }).then(
              (r) => r.compositingReasonIds,
              () => [] as string[],
            ),
          ),
        );
        return why.filter((ids) => ids.includes("Canvas")).length;
      };
      /** The canvases that hold a layer once Chrome has told of the last change: on a busy machine a moment later. */
      const canvasLayers = async (expected: number) => {
        for (let i = 0; i < 40 && (await layersNow()) !== expected; i++) await Bun.sleep(50);
        return layersNow();
      };
      /** Every frame from `step` on: how many of the `places` it shows, once the mark says it holds the step. */
      const shown = async (step: string, places: number) => {
        // The first frame sent is the one on screen: the last step's mark is off it by then.
        await run("document.getElementById('mark').style.background = ''");
        await run("new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))");
        await Bun.sleep(50);
        frames = [];
        await send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
        await Bun.sleep(100);
        await run(`${step}; mark()`);
        await Bun.sleep(600);
        await send("Page.stopScreencast");
        return reader.run<number[]>(`(async () => {
          const seen = [];
          for (const data of ${JSON.stringify(frames)}) {
            const image = new Image();
            image.src = "data:image/png;base64," + data;
            await image.decode();
            const c = document.createElement("canvas");
            c.width = image.width;
            c.height = image.height;
            const g = c.getContext("2d");
            g.drawImage(image, 0, 0);
            const at = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3).join();
            if (at(10, 50) !== "0,0,255") continue;
            seen.push(Array.from({ length: ${places} }, (_, i) => at(10 + 20 * i, 10)).filter((c) => c === "0,255,0").length);
          }
          return seen;
        })()`);
      };
      const always = async (step: string, places: number) => {
        const seen = await shown(step, places);
        expect([step, seen.length > 0, [...new Set(seen)]]).toEqual([step, true, [places]]);
      };

      await always("add(4, 'a')", 4);
      expect(await run<string[]>("drawn")).toEqual(["a"]);
      expect(await canvasLayers(0)).toBe(0);
      await always("add(2, 'a')", 6);
      await always("move(1)", 6);
      expect(await canvasLayers(1)).toBe(1);
      await always("rest(1, 'a')", 6);
      expect(await canvasLayers(0)).toBe(0);
      await always("rest(2, 'b')", 6);
      await always("leave(0)", 5);
      expect(await run<string[]>("drawn")).toEqual(["a", ...Array(20).fill("moving"), "b"]);
      expect(await run<number>("document.querySelectorAll('canvas').length")).toBe(5);
    } finally {
      browser.close(9);
      rmSync(work, { recursive: true, force: true });
    }
  },
  30_000,
);
