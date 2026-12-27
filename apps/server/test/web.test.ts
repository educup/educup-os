import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createApp } from "../src/app";
import { createTestServer } from "./harness";

/**
 * One process serves the API and the built web app (apps/web → WEB_DIR).
 * Client-side routes fall back to
 * index.html; /api/* never does.
 */
let dir: string;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "agentes-web-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dir, "assets", "app.js"), "console.log(1)");
  mkdirSync(join(dir, "runner"));
  writeFileSync(join(dir, "runner", "agentes-runner.mjs"), "#!/usr/bin/env node\nconsole.log('runner')");
  writeFileSync(join(dir, "sw.js"), "self.addEventListener('push', () => {})");
  writeFileSync(join(dir, "manifest.webmanifest"), '{"name":"agentes.chat"}');
  writeFileSync(join(dir, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(join(dir, "unavailable.html"), "<!doctype html><p>Unavailable</p>");
  app = createApp({ edition: "cloud", version: "test", modules: [], pingDatabase: async () => {}, webDir: dir });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("web app serving", () => {
  test("serves built assets", async () => {
    const res = await app.request("/assets/app.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("console.log(1)");
    // Mermaid's bundle is one of them, run by a sandboxed frame (an opaque origin) as a classic script: it must be
    // JavaScript and loadable from another origin.
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(res.headers.get("cross-origin-resource-policy")).toBeNull();
  });

  test("a script goes compressed when the build wrote it so and the browser takes it", async () => {
    writeFileSync(join(dir, "assets", "app.js.br"), "brotli bytes");
    writeFileSync(join(dir, "assets", "app.js.gz"), "gzip bytes");
    const br = await app.request("/assets/app.js", { headers: { "accept-encoding": "gzip, deflate, br" } });
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("content-type")).toContain("text/javascript");
    expect(br.headers.get("vary")).toContain("Accept-Encoding");
    expect(await br.text()).toBe("brotli bytes");
    const gz = await app.request("/assets/app.js", { headers: { "accept-encoding": "gzip" } });
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    const plain = await app.request("/assets/app.js");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe("console.log(1)");
    rmSync(join(dir, "assets", "app.js.br"));
    rmSync(join(dir, "assets", "app.js.gz"));
  });

  test("the page goes compressed too, in one trip, and whole to who can't read it so", async () => {
    const whole = `<!doctype html><div id="root"></div><!-- ${"boot ".repeat(3000)} -->`;
    const before = readFileSync(join(dir, "index.html"), "utf8");
    writeFileSync(join(dir, "index.html"), whole);
    try {
      const ask = (encoding?: string, path = "/org/abc") =>
        app.request(path, encoding ? { headers: { "accept-encoding": encoding } } : undefined);
      const br = await ask("gzip, deflate, br, zstd");
      expect(br.headers.get("content-encoding")).toBe("br");
      expect(br.headers.get("content-type")).toContain("text/html");
      expect(br.headers.get("cache-control")).toBe("no-cache");
      expect(br.headers.get("x-robots-tag")).toBe("noindex");
      const bytes = await br.bytes();
      expect(br.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(brotliDecompressSync(bytes).toString()).toBe(whole);
      const gz = await ask("gzip;q=0.8, br;q=0");
      expect(gz.headers.get("content-encoding")).toBe("gzip");
      expect(gunzipSync(await gz.bytes()).toString()).toBe(whole);
      for (const refused of [undefined, "identity", "br;q=0, gzip;q=0"]) {
        const plain = await ask(refused);
        expect(plain.headers.get("content-encoding")).toBeNull();
        expect(await plain.text()).toBe(whole);
      }
      // A cache in front keeps one of each.
      for (const res of [await ask("br"), await ask()]) expect(res.headers.get("vary")).toContain("Accept-Encoding");
      // The next build's page, never the one kept from before.
      writeFileSync(join(dir, "index.html"), whole.replaceAll("boot", "next"));
      expect(brotliDecompressSync(await (await ask("br")).bytes()).toString()).toContain("next next");
    } finally {
      writeFileSync(join(dir, "index.html"), before);
    }
  });

  test("an icon is kept for a day, then only asked about; the service worker and the page are asked for each time", async () => {
    const icon = await app.request("/favicon.svg");
    expect(icon.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
    expect(await icon.text()).toContain("<svg");
    const etag = icon.headers.get("etag") ?? "";
    const same = await app.request("/favicon.svg", { headers: { "if-none-match": `"other", ${etag}` } });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe("");
    expect(same.headers.get("etag")).toBe(etag);
    const before = readFileSync(join(dir, "favicon.svg"), "utf8");
    writeFileSync(join(dir, "favicon.svg"), "<svg><!-- new --></svg>");
    try {
      const changed = await app.request("/favicon.svg", { headers: { "if-none-match": etag } });
      expect(changed.status).toBe(200);
      expect(await changed.text()).toContain("new");
    } finally {
      writeFileSync(join(dir, "favicon.svg"), before);
    }
    for (const path of ["/sw.js", "/", "/unavailable.html", "/runner/agentes-runner.mjs"])
      expect({ path, cache: (await app.request(path)).headers.get("cache-control") }).toEqual({
        path,
        cache: "no-cache",
      });
  });

  test("the extension link downloads this build's ZIP and never serves the app in its place", async () => {
    const path = "/downloads/agentes-chat-chromium.zip";
    const missing = await app.request(path);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    mkdirSync(join(dir, "downloads"));
    const bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
    writeFileSync(join(dir, path), bytes);
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="agentes-chat-chromium.zip"');
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.bytes()).toEqual(bytes);
  });

  test("hashed assets open from disk; index.html is always revalidated", async () => {
    const asset = await app.request("/assets/app.js");
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    for (const path of ["/", "/org/abc/c/def"]) {
      const res = await app.request(path);
      expect(res.headers.get("cache-control")).toBe("no-cache");
    }
  });

  test("a build file that isn't there is a 404 nobody keeps, never index.html", async () => {
    for (const path of ["/assets/missing.js", "/assets/index-old.css"]) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).not.toContain('<div id="root">');
    }
  });

  test("client-side routes get index.html", async () => {
    for (const path of ["/", "/login", "/org/abc/c/def", "/invite/some-token"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<div id="root">');
    }
  });

  test("a well-known file this build doesn't ship is a 404, never index.html", async () => {
    for (const path of [
      "/robots.txt",
      "/sitemap.xml",
      "/sitemap_index.xml",
      "/sitemap-index.xml",
      "/llms.txt",
      "/llms-full.txt",
      "/ads.txt",
      "/app-ads.txt",
      "/humans.txt",
      "/security.txt",
    ]) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('<div id="root">');
    }
  });

  test("a well-known file the build does ship is served", async () => {
    writeFileSync(join(dir, "llms.txt"), "# agentes.chat");
    try {
      const res = await app.request("/llms.txt");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("# agentes.chat");
      expect(res.headers.get("x-robots-tag")).toBeNull();
    } finally {
      rmSync(join(dir, "llms.txt"));
    }
  });

  test("an app address that ends like a file still gets index.html", async () => {
    for (const path of [
      "/org/abc/wiki/notes.md",
      "/org/abc/wiki/robots.txt",
      "/org/abc/wiki/sitemap.xml",
      "/org/acme.example/c/def",
      "/invite/a.b.c",
      "/invite/sitemap.xml",
      "/robots.txt.bak",
      "/my-sitemap.xml",
    ]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<div id="root">');
    }
  });

  test("every page of the app tells search engines not to index it", async () => {
    for (const path of ["/", "/login", "/org/abc/c/def", "/invite/some-token", "/index.html", "/unavailable.html"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toStartWith("text/html");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
  });

  test("only pages say noindex: the API, build files, the service worker, the manifest and pictures don't", async () => {
    for (const path of [
      "/api/health",
      "/api/app/nothing-here",
      "/assets/app.js",
      "/assets/missing.js",
      "/sw.js",
      "/manifest.webmanifest",
      "/favicon.svg",
      "/runner/agentes-runner.mjs",
      "/robots.txt",
    ]) {
      const res = await app.request(path);
      expect(res.headers.get("content-type")).not.toStartWith("text/html");
      expect(res.headers.get("x-robots-tag")).toBeNull();
    }
  });

  test("a /.well-known answer of the server's own doesn't say noindex", async () => {
    const t = await createTestServer();
    try {
      const { db, auth, config, adapters } = t;
      const full = createApp({
        edition: "selfhost",
        version: "test",
        modules: [],
        pingDatabase: async () => {},
        services: { db, auth, config, adapters },
        webDir: dir,
      });
      for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"]) {
        const res = await full.request(path);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toStartWith("application/json");
        expect(res.headers.get("x-robots-tag")).toBeNull();
      }
      // Not set up on this server: a 404 of its own, not the app's page.
      const links = await full.request("/.well-known/assetlinks.json");
      expect(links.status).toBe(404);
      expect(links.headers.get("x-robots-tag")).toBeNull();
      expect((await full.request("/")).headers.get("x-robots-tag")).toBe("noindex");
    } finally {
      await t.close();
    }
  });

  test("serves EducUp mobile associations from deployment env ahead of the web app", async () => {
    const uploadFingerprint = Array(32).fill("ab").join(":");
    const playFingerprint = Array(32).fill("cd").join(":");
    const t = await createTestServer({
      env: {
        PUBLIC_URL: "https://os.educup.io",
        APPLE_TEAM_ID: "ABCDE12345",
        APPLE_APP_BUNDLE_ID: "io.educup.os",
        ANDROID_APP_PACKAGE: "io.educup.os",
        ANDROID_APP_CERT_SHA256: `${uploadFingerprint},${playFingerprint}`,
      },
    });
    try {
      const { db, auth, config, adapters } = t;
      const full = createApp({
        edition: "selfhost",
        version: "test",
        modules: [],
        pingDatabase: async () => {},
        services: { db, auth, config, adapters },
        webDir: dir,
      });
      for (const path of ["/.well-known/apple-app-site-association", "/apple-app-site-association"]) {
        const apple = await full.request(path);
        expect(apple.status).toBe(200);
        expect(apple.headers.get("content-type")).toStartWith("application/json");
        expect(await apple.json()).toMatchObject({
          applinks: { details: [{ appIDs: ["ABCDE12345.io.educup.os"] }] },
        });
      }
      const android = await full.request("/.well-known/assetlinks.json");
      expect(android.status).toBe(200);
      expect(android.headers.get("content-type")).toStartWith("application/json");
      expect(await android.json()).toEqual([
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: {
            namespace: "android_app",
            package_name: "io.educup.os",
            sha256_cert_fingerprints: [uploadFingerprint.toUpperCase(), playFingerprint.toUpperCase()],
          },
        },
      ]);
    } finally {
      await t.close();
    }
  });

  test("unknown API routes stay JSON 404s", async () => {
    const res = await app.request("/api/app/nothing-here");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  test("API answers are never stored, even at a path that ends like a file", async () => {
    const health = await app.request("/api/health");
    expect(health.status).toBe(200);
    expect(health.headers.get("cache-control")).toBe("no-store");
    const missing = await app.request("/api/app/x.png");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
  });

  test("every response refuses framing and pins the base URI (clickjacking defense)", async () => {
    for (const path of ["/", "/login", "/api/health"]) {
      const res = await app.request(path);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(res.headers.get("content-security-policy")).toContain("object-src 'none'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  test("what the API answers with runs nothing when a browser opens it, and our pages still run", async () => {
    const policy = async (path: string) => (await app.request(path)).headers.get("content-security-policy") ?? "";
    for (const path of ["/api/health", "/api/app/x.png"]) {
      expect(await policy(path)).toContain("script-src 'none'");
      expect(await policy(path)).toContain("frame-ancestors 'none'");
    }
    expect(await policy("/login")).not.toContain("script-src");
  });

  test("a frame on our pages can't navigate to another site", async () => {
    const policy = (await app.request("/")).headers.get("content-security-policy") ?? "";
    const frames = policy.split(";").find((d) => d.trim().startsWith("frame-src")) ?? "";
    expect(frames).toContain("blob:");
    expect(frames).not.toContain("*");
    expect(frames).not.toContain("https: ");
  });

  test("the runner bundle: JavaScript, revalidated, and never index.html when missing", async () => {
    const res = await app.request("/runner/agentes-runner.mjs");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.text()).toContain("runner");
    const missing = await app.request("/runner/other.mjs");
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain('<div id="root">');
  });
});
