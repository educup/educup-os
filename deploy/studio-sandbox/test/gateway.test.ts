import { expect, test } from "bun:test";
import { gateway, type Operation } from "../src/gateway";

const env = {
  CONTROL_ORIGIN: "https://boxes.company.test",
  WORKSPACE_ORIGIN: "https://chat.company.test",
  PREVIEW_ORIGIN: "https://apps.preview.invalid",
  CONTROL_TOKEN: "x".repeat(48),
};
const id = "d-" + "a".repeat(48),
  origin = "https://" + id + ".apps.preview.invalid";
const session = "slv_" + "x".repeat(42);
const launch = "slp_" + "q".repeat(42);
function fixture() {
  let calls = 0,
    proxies = 0,
    auth = 0,
    revoked = false;
  const last: Request[] = [];
  const project = (name: string) => {
    expect(name).toBe(id);
    return {
      async run(input: Operation) {
        calls++;
        return Response.json({ value: input.kind });
      },
      async forward(request: Request, generation: string, revision: string) {
        expect([generation, revision]).toEqual(["current", "v1"]);
        proxies++;
        last.push(request);
        return new Response("OK", {
          headers: {
            "set-cookie": "fake=1",
            "access-control-allow-origin": "*",
            "content-type": "text/html",
            "service-worker-allowed": "/",
            location: "https://example.com",
          },
        });
      },
    };
  };
  const network: typeof fetch = Object.assign(
    async (url: RequestInfo | URL, options?: RequestInit) => {
      const req = new Request(url, options);
      expect(req.url).toBe(env.WORKSPACE_ORIGIN + "/api/apps/preview");
      expect(req.headers.get("origin")).toBe(origin);
      const token = req.headers.get("authorization")?.slice(7);
      if (revoked || ![session, launch].includes(token ?? "")) return new Response(null, { status: 403 });
      auth++;
      return Response.json({
        generation: "current",
        revision: "v1",
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        accessToken: token === launch ? session : undefined,
      });
    },
    { preconnect: fetch.preconnect },
  );
  return {
    run: (path: string, init?: RequestInit) => gateway(new Request(path, init), env, project, network),
    status: () => ({ proxies, calls, auth }),
    last,
    revoke() {
      revoked = true;
    },
  };
}
test("control requires a separate secret and refuses running a build inside a live draft", async () => {
  const f = fixture();
  const path = env.CONTROL_ORIGIN + "/v1/" + id;
  const operation = { kind: "open", seconds: 60, revision: "b".repeat(64), key: crypto.randomUUID() };
  const headers = { authorization: "Bearer " + env.CONTROL_TOKEN };
  const req = { method: "POST", body: JSON.stringify(operation) };
  expect((await f.run(path, req)).status).toBe(403);
  expect((await f.run(path, { ...req, headers: { authorization: "Bearer " + "z".repeat(48) } })).status).toBe(403);
  expect((await f.run(path, { ...req, headers, body: JSON.stringify({ ...operation, kind: "build" }) })).status).toBe(
    400,
  );
  expect((await f.run(path, { ...req, headers })).status).toBe(200);
  expect(f.status()).toEqual({ proxies: 0, calls: 1, auth: 0 });
});
test("only a same-site single-use exchange sets an HTTP-only host cookie, every preview request revalidates access", async () => {
  const f = fixture(),
    path = origin + "/_workspace/session";
  const entry = await f.run(origin + "/_workspace/open");
  expect(entry.status).toBe(200);
  expect(await entry.text()).toContain("replaceState");
  const init = { method: "POST", body: launch };
  expect((await f.run(path, init)).status).toBe(403);
  expect((await f.run(path, { ...init, headers: { origin: "https://evil.invalid" } })).status).toBe(403);
  const opened = await f.run(path, { ...init, headers: { origin } });
  expect(opened.status).toBe(204);
  expect(opened.headers.get("set-cookie")).toContain("Path=/; Secure; HttpOnly; SameSite=Strict");
  const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
  const headers = { cookie: cookie + "; unrelated=other", authorization: "Bearer other" };
  expect((await f.run(origin)).status).toBe(403);
  expect((await f.run(origin + "/x", { headers: { ...headers, upgrade: "websocket" } })).status).toBe(403);
  expect(
    (await f.run(origin + "/x", { headers: { ...headers, upgrade: "websocket", origin: env.WORKSPACE_ORIGIN } }))
      .status,
  ).toBe(403);
  const r = await f.run(origin + "/foo?v=3", { headers });
  expect(await r.text()).toBe("OK");
  expect(f.last[0]?.url).toBe("http://localhost:5173/foo?v=3");
  for (const h of ["cookie", "authorization", "origin"]) expect(f.last[0]?.headers.get(h)).toBeNull();
  for (const h of ["set-cookie", "location", "service-worker-allowed", "access-control-allow-origin"])
    expect(r.headers.get(h)).toBeNull();
  expect(r.headers.get("content-security-policy")).toContain("worker-src 'none'");
  expect(r.headers.get("cache-control")).toContain("no-store");
  f.revoke();
  expect((await f.run(origin + "/@vite/client", { headers })).status).toBe(403);
  expect((await f.run(origin + "/ws", { headers: { ...headers, origin, upgrade: "websocket" } })).status).toBe(403);
  expect(f.status()).toEqual({ proxies: 1, calls: 0, auth: 2 });
});
