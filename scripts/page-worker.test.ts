import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch } from "./geometry/check";

/** The service worker that opens the app from the kept page (`KEEP_PAGE`, ADR 0330), in a real Chrome. */
setDefaultTimeout(60_000);

const source = await Bun.file(join(import.meta.dir, "../apps/web/public/sw.js")).text();
/** What the server is now: its version, whether it has pages kept, how long it takes, whether it answers at all. */
const now = { version: "one", keep: true, wait: 0, down: false, worker: null as string | null };
/** Pages asked for since the last look, and how. */
let pages: string[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const type = (value: string) => ({ "content-type": value, "cache-control": "no-cache" });
    if (pathname === "/sw.js")
      return new Response(now.worker ?? `${now.keep ? "self.KEEP_PAGE = true;\n" : ""}${source}`, {
        headers: type("text/javascript"),
      });
    // Only this version's files are here: a deploy deletes the ones before.
    if (pathname.startsWith("/assets/"))
      return pathname === `/assets/${now.version}.js`
        ? new Response(`document.body.dataset.ran = "${now.version}";`, {
            headers: { ...type("text/javascript"), "cache-control": "no-store" },
          })
        : new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    if (!pathname.startsWith("/org/")) return new Response("ok");
    pages.push(request.headers.get("cache-control") ?? "");
    await Bun.sleep(now.wait);
    // As index.html does with a file that is gone: load the page again, once.
    return new Response(
      `<!doctype html><body data-page="${now.version}"><script>
        navigator.serviceWorker.addEventListener("message", (e) => { document.body.dataset.heard = e.data.type; });
        const gone = () => { if (!sessionStorage.again) { sessionStorage.again = 1; location.reload(); } };
      </script><script src="/assets/${now.version}.js" onerror="gone()"></script>`,
      { headers: { ...type("text/html"), ...(now.keep ? { "x-agentes-keep-page": "1" } : {}) } },
    );
  },
});
const site = `http://localhost:${server.port}`;
const profile = mkdtempSync(join(tmpdir(), "page-worker-"));
let browser: Awaited<ReturnType<typeof launch>>;
let cdp: <T>(method: string, params?: object) => Promise<T>;
const run = async <T>(expression: string) =>
  (await cdp<{ result: { value: T } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }))
    .result.value;

beforeAll(async () => {
  browser = await launch(findChrome(), profile);
  const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  cdp = (method, params = {}) => browser.send(method, params, sessionId);
  for (const domain of ["Page", "Runtime", "Network"]) await cdp(`${domain}.enable`);
});
afterAll(() => {
  browser?.close(9);
  void server.stop(true);
  rmSync(profile, { recursive: true, force: true });
});

/** Opens the app as a person does, and waits until its page ran: which one, and after how long. */
async function open(limit = 15_000) {
  await cdp("Page.navigate", { url: "about:blank" });
  pages = [];
  const from = Date.now();
  void cdp("Page.navigate", { url: `${site}/org/o1` }).catch(() => {});
  while (Date.now() - from < limit) {
    const ran = await run<string | undefined>("document.body?.dataset.ran").catch(() => undefined);
    if (ran) return { ran, ms: Date.now() - from };
    await Bun.sleep(20);
  }
  return { ran: null, ms: limit };
}
/** Registers the worker as the app does, and waits until it is the one in charge. */
const settle = async () => {
  await run(
    `navigator.serviceWorker.register("/sw.js").then((r) => r.update()).catch(() => {}).then(() => navigator.serviceWorker.ready).then(() => 1)`,
  );
  await Bun.sleep(700);
};
const kept = () => run<number>(`caches.open("agentes-page").then((c) => c.keys()).then((k) => k.length)`);
const line = (offline: boolean) =>
  cdp("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

test("on a quick network the server's page opens each time; a slow one opens the kept page, and says when it is old", async () => {
  await open();
  await settle();
  expect((await open()).ran).toBe("one");
  await Bun.sleep(300);
  expect(await kept()).toBe(1);
  now.wait = 3_000;
  const slow = await open();
  expect(slow.ran).toBe("one");
  expect(slow.ms).toBeGreaterThan(400);
  expect(slow.ms).toBeLessThan(2_000);
  now.wait = 0;
});

test("a deploy deleted the kept page's files: it loads again by itself, from the server, and stays there", async () => {
  now.version = "two";
  now.wait = 2_000;
  const after = await open();
  expect(after.ran).toBe("two");
  // The kept page at once, its file missing, then the server's page however long it takes: two pages asked, no more.
  expect(pages).toHaveLength(2);
  now.wait = 0;
  expect((await open()).ran).toBe("two");
  expect(pages).toHaveLength(1);
});

test("switched off on the server: the next opening that reaches it lets go of the page, and nothing answers for it after", async () => {
  await settle();
  await open();
  await Bun.sleep(300);
  expect(await kept()).toBe(1);
  now.keep = false;
  now.wait = 1_500;
  // This one may still open the kept page; its worker hears the server meanwhile.
  await open();
  await Bun.sleep(3_000);
  expect(await run<boolean>(`caches.has("agentes-page")`)).toBe(false);
  const next = await open();
  expect(next.ms).toBeGreaterThan(1_400);
  now.wait = 0;
  expect(await run<number>("Math.round(performance.getEntriesByType('navigation')[0].workerStart)")).toBe(0);
});

test("a worker shipped broken, failing every opening: the server's next one takes its place by itself", async () => {
  now.keep = true;
  now.worker = `
    self.addEventListener("install", () => self.skipWaiting());
    self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
    self.addEventListener("fetch", (e) => { if (e.request.mode === "navigate") e.respondWith(Promise.reject(1)); });`;
  await open();
  await settle();
  expect((await open(2_500)).ran).toBe(null);
  now.worker = null;
  now.keep = false;
  // The opening that still fails has the browser ask for the worker again; the one after it is the server's.
  await open(2_500);
  expect((await open()).ran).toBe("two");
});
