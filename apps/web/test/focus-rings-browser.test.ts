import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "../../../scripts/geometry/check";

/*
 * The mark that keeps rings off what the pointer focused (`trackInput`, `data-pointed`) against the browser's own idea
 * of the focus, in Chrome: after each step the focused control shows a ring exactly when the keys lead (`<html>`
 * without data-pointer), wherever the focus went and whoever moved it.
 */

let chrome: string | null = null;
try {
  chrome = findChrome();
} catch {
  // No Chrome on this machine: CI's has one.
}

const PAGE = `<!doctype html><html><head><style>
  :focus-visible { --shown: 1 }
  html:not([data-pointer]) :focus-visible { --keys: 1 }
  :focus-visible:not([data-pointed]) { --ring: 1 }
  .row:focus-within { --within: 1 }
</style></head><body>
<input id="first" autofocus><button id="a">a</button><div class="row"><button id="in">in</button></div>
<input id="field"><textarea id="box"></textarea><label id="label" for="field">field</label><a id="link" href="#x">link</a>
<div id="group" tabindex="-1">group</div><div id="shadow"></div>
<iframe id="frame" srcdoc="<button id=x>x</button><input id=y>"></iframe><button id="last">last</button>
<dialog id="dialog"><button id="ok" autofocus>ok</button><input id="name"></dialog>
<script>shadow.attachShadow({ mode: "open", delegatesFocus: true }).innerHTML = "<button>1</button><button>2</button>";</script>
<script src="track.js"></script></body></html>`;

test.skipIf(!chrome)(
  "a ring shows exactly while the keys lead: tabbing, pressing, dialogs, code, frames, shadow roots, and a window left and back",
  async () => {
    const work = mkdtempSync(join(tmpdir(), "rings-"));
    const entry = join(work, "entry.ts");
    writeFileSync(
      entry,
      `import { trackInput } from ${JSON.stringify(join(import.meta.dir, "../../../packages/ui/src/device.ts"))}; trackInput(); document.documentElement.dataset.ready = "";`,
    );
    const built = await Bun.build({ entrypoints: [entry], target: "browser", format: "iife" });
    writeFileSync(join(work, "track.js"), await (built.outputs[0] as Blob).text());
    writeFileSync(join(work, "page.html"), PAGE);
    const browser = await launch(chrome as string, join(work, "chrome"));
    try {
      const open = async (url: string) => {
        const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url });
        const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        return (method: string, params: object = {}) =>
          browser.send<{ result: { value: unknown } }>(method, params, sessionId);
      };
      const page = await open(`file://${join(work, "page.html")}`);
      const run = async <T>(expression: string) =>
        (await page("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value as T;
      const pause = () => new Promise((r) => setTimeout(r, 60));
      for (let i = 0; i < 100 && !(await run("document.documentElement?.dataset.ready === ''")); i++) await pause();
      await page("Page.bringToFront");
      await pause();

      const wrong: string[] = [];
      const seen: string[] = [];
      /** What shows now: the focused control, whether the browser would ring it, and whether we do. */
      const check = async (step: string) => {
        await pause();
        const { off, held, native, ring } = await run<{ off: string[]; held: string; native: boolean; ring: boolean }>(
          `(() => {
            const at = (el, name) => getComputedStyle(el).getPropertyValue(name) === "1";
            const own = (el, name) => at(el, name) && !(el.parentElement && at(el.parentElement, name));
            const all = [...document.querySelectorAll("body, body *")];
            const held = document.activeElement;
            return {
              off: all.filter((el) => at(el, "--keys") !== at(el, "--ring")).map((el) => el.id || el.tagName),
              held: held?.id ?? "",
              native: Boolean(held && own(held, "--shown")),
              ring: Boolean(held && own(held, "--ring")),
            };
          })()`,
        );
        if (off.length) wrong.push(`${step}: ${off.join(", ")}`);
        seen.push(`${step}: ${held || "nothing"}${native ? " native" : ""}${ring ? " ring" : ""}`);
      };
      const tab = async (modifiers = 0) => {
        for (const type of ["rawKeyDown", "keyUp"])
          await page("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers });
      };
      const press = async (id: string) => {
        const { x, y } = await run<{ x: number; y: number }>(
          `(() => { const r = document.getElementById("${id}").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
        );
        for (const type of ["mousePressed", "mouseReleased"])
          await page("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      };

      await check("focused before the tracker came");
      await press("field");
      await check("press a field");
      await run("document.getElementById('a').focus()");
      await check("code focuses a button");
      await tab();
      await check("tab");
      await press("in");
      await check("press inside a row");
      await tab();
      await check("tab again");
      await run("document.getElementById('box').focus()");
      await check("code moves the focus while the keys lead");
      await press("label");
      await check("press a label");
      await run("document.getElementById('dialog').showModal()");
      await check("a dialog takes the focus after a press");
      await tab();
      await check("tab in the dialog");
      await run("document.getElementById('dialog').close()");
      await check("the dialog gives it back");
      await run("document.getElementById('group').focus()");
      await tab();
      await check("tab into a shadow root");
      await tab();
      await check("tab inside it");
      await press("shadow");
      await check("press in the shadow root");
      await tab();
      await tab();
      await tab();
      await check("tab into the frame");
      await press("frame");
      await check("press in the frame");
      await run("document.getElementById('field').focus()");
      await check("code takes it out of the frame");
      const other = await open("about:blank");
      await other("Page.bringToFront");
      await check("another window comes forward");
      await run("document.getElementById('box').focus()");
      await check("code moves it meanwhile");
      await page("Page.bringToFront");
      await check("back in the window");
      await tab();
      await check("tab once back");
      await other("Page.bringToFront");
      await run("document.getElementById('last').focus()");
      await page("Page.bringToFront");
      await check("left and back with the keys");
      await run("document.activeElement.remove()");
      await check("the focused one leaves the page");

      expect(wrong).toEqual([]);
      // The steps reached what they say, rings on and off where the browser alone would draw one.
      for (const step of [
        "focused before the tracker came: first native",
        "press a field: field native",
        "tab: in native ring",
        "press inside a row: in native",
        "code moves the focus while the keys lead: box native ring",
        "a dialog takes the focus after a press: ok",
        "the dialog gives it back: field native ring",
        "press in the frame: frame",
        "back in the window: box native ring",
      ])
        expect(seen).toContain(step);
    } finally {
      browser.close(9);
      rmSync(work, { recursive: true, force: true });
    }
  },
  30_000,
);
