import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "../../../scripts/geometry/check";
import { autoGrowPage } from "./auto-grow-page";

/*
 * A text box that follows its text (`useAutoGrow`, packages/ui) in Chrome, with the kit's own styles, beside a twin
 * measured the plain way at every width ("auto", then read): both are always as tall, whatever they hold and whichever
 * way the width goes. And a box whose height can't change is left alone while the width glides.
 */

let chrome: string | null = null;
try {
  chrome = findChrome();
} catch {
  // No Chrome on this machine: CI's has one.
}

test.skipIf(!chrome)(
  "a text box is as tall as one measured anew, at every width and with every text, and rests while a glide changes neither",
  async () => {
    const work = mkdtempSync(join(tmpdir(), "auto-grow-"));
    const page = await autoGrowPage(work);
    const browser = await launch(chrome as string, join(work, "chrome"));
    try {
      const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: `file://${page}` });
      const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      const run = async <T>(expression: string) => {
        const r = await browser.send<{
          result: { value: T };
          exceptionDetails?: { exception?: { description?: string } };
        }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessionId);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
        return r.result.value;
      };
      for (let i = 0; i < 100 && !(await run("document.documentElement?.dataset.ready === ''")); i++)
        await Bun.sleep(50);
      for (const scale of [1, 1.25]) {
        await browser.send(
          "Emulation.setDeviceMetricsOverride",
          { width: 900, height: 700, deviceScaleFactor: scale, mobile: false },
          sessionId,
        );
        expect(await run<string[]>("differ()")).toEqual([]);
        // A message sent leaves its box as it stood before: known, not measured.
        expect(await run<object>("emptied()")).toEqual({ wrong: [], asked: [] });
      }
      const { still, moved } = await run<{ still: string[]; moved: string[] }>("touched()");
      expect(still).toEqual([]);
      expect(moved.length).toBeGreaterThan(0);
    } finally {
      browser.close();
      rmSync(work, { recursive: true, force: true });
    }
  },
  60_000,
);
