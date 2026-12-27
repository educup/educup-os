/** Run a generated leave app in the real scripts-only React host with a synthetic session. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { prepare } from "../packages/engine/src/studio/manifest";
import { starter } from "../packages/engine/src/studio/starters";
import { findChrome, launch, openTab } from "./geometry/check";

const builtApp = await prepare(starter("Time off", "Example", "leave"));
const page = { entry: builtApp.manifest.entry, digest: builtApp.digest, files: JSON.parse(builtApp.artifact) };
const out = await mkdtemp(join(tmpdir(), "studio-frame-"));
try {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "../apps/web/scripts/studio-frame-case.tsx")],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!built.success || built.outputs.length !== 1 || !built.outputs[0]) throw new Error(String(built.logs));
  await Bun.write(join(out, "host.js"), built.outputs[0]);
  const path = join(out, "index.html");
  await Bun.write(
    path,
    `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-src 'self' blob: data:; base-uri 'self'; object-src 'none'"></head><body><script id="fixture" type="application/json">${JSON.stringify(page).replaceAll("<", "\\u003c")}</script><script src="host.js"></script></body></html>`,
  );
  const browser = await launch(findChrome(), join(out, "profile"));
  try {
    for (const name of ["web", "android", "ios"]) {
      const tab = await openTab(browser.send, pathToFileURL(path).href + (name === "web" ? "" : "?" + name));
      let result = "";
      for (let n = 0; n < 240; n++) {
        result = await tab.run<string>('document.documentElement?.dataset?.status || ""');
        if (result && result !== "running") break;
        await Bun.sleep(100);
      }
      if (result !== "ok") throw Error(`${name} app check: ${result || "browser entry did not load"}`);
      console.log(
        name,
        "passed opaque origin, network isolation, locale, theme, restricted sharing, form validation and approval.",
      );
    }
  } finally {
    // Let the isolated profile flush before removing it. On Windows a forced tree shutdown
    // can race Chrome's own descendants and leave the parent waiting for its process handle.
    const stopped = browser
      .send("Browser.close")
      .then(() => browser.exited)
      .then(
        () => true,
        () => false,
      );
    if (!(await Promise.race([stopped, Bun.sleep(4000).then(() => false)]))) {
      browser.close();
      await browser.exited;
    }
  }
} finally {
  await removeProfile();
}
// As in the geometry suite, a closed browser's pipe can outlive the successful check.
process.exit(0);

async function removeProfile() {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(out, { recursive: true, force: true, maxRetries: 3 });
      break;
    } catch (error) {
      if (
        process.platform !== "win32" ||
        attempt >= 30 ||
        !["EBUSY", "EPERM", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")
      )
        throw error;
      await Bun.sleep(500);
    }
  }
}
