/** bun scripts/support-panel-check.ts. Run the public stdio sample's actual HTML through the React host in Chromium. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { page } from "../packages/engine/scripts/support-panel.fixture";
import { findChrome, launch, openTab } from "./geometry/check";

const out = await mkdtemp(join(tmpdir(), "support-panel-"));
try {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "../apps/web/scripts/support-panel-case.tsx")],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!built.success || built.outputs.length !== 1 || !built.outputs[0]) throw new Error(String(built.logs));
  await Bun.write(join(out, "host.js"), built.outputs[0]);
  const path = join(out, "index.html");
  await Bun.write(
    path,
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-src blob:; connect-src 'none'"></head><body><script id="fixture" type="application/json">${JSON.stringify(page).replaceAll("<", "\\u003c")}</script><script src="host.js"></script></body></html>`,
  );
  const browser = await launch(findChrome(), join(out, "profile"));
  try {
    const tab = await openTab(browser.send, pathToFileURL(path).href);
    let result = "";
    for (let n = 0; n < 240; n++) {
      result = await tab.run<string>('document.documentElement?.dataset?.status || ""');
      if (result && result !== "running") break;
      await Bun.sleep(100);
    }
    if (result !== "ok") throw Error(`Panel check: ${result || "browser entry did not load"}`);
    console.log("Support panel passed: opaque origin, resize, locale, theme, restricted read, error and fallback.");
  } finally {
    browser.close();
    await browser.exited;
  }
} finally {
  await rm(out, { recursive: true, force: true, maxRetries: 3 });
}
