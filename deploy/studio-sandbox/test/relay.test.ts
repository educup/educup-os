import { expect, test } from "bun:test";
import { createRelay, deleteRelay, relayLease } from "../src/relay";

const env = {
  RELAY_ACCOUNT: "a".repeat(32),
  RELAY_TOKEN: "control-only-secret",
  PREVIEW_ORIGIN: "https://acme.workers.dev",
};
const id = "d-" + "2".repeat(48);
const lease = relayLease(env, id)!;
const root = "https://api.cloudflare.com/client/v4/accounts/" + env.RELAY_ACCOUNT + "/workers/scripts/" + id;
function account() {
  let tag: string | undefined,
    enabled = false,
    preview = true,
    lost = false;
  const writes: string[] = [];
  const calls: Request[] = [];
  let code = "";
  const network = Object.assign(
    async (path: RequestInfo | URL, init?: RequestInit) => {
      const r = new Request(path, init);
      calls.push(r);
      expect(r.headers.get("authorization")).toBe("Bearer " + env.RELAY_TOKEN);
      expect(r.redirect).toBe("error");
      expect(r.url.startsWith(root)).toBeTrue();
      const suffix = r.url.slice(root.length);
      const ok = (result: unknown) => Response.json({ result, success: true });
      if (r.method !== "GET") writes.push(r.method + suffix);
      if (suffix === "/settings" && r.method === "GET")
        return tag
          ? ok({ tags: [tag] })
          : Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
      if (!suffix && r.method === "PUT") {
        expect(r.headers.get("if-none-match")).toBe("*");
        const form = await r.formData();
        const contents = String(form.get("metadata"));
        const meta = JSON.parse(contents);
        expect(meta.bindings).toEqual([{ type: "service", name: "GATEWAY", service: "workspace-preview" }]);
        code = await (form.get("index.mjs") as Blob).text();
        expect(contents + code).not.toContain(env.RELAY_TOKEN);
        tag = meta.tags[0];
        if (lost) throw Error("upload response lost");
        return ok({});
      }
      if (suffix === "/subdomain") {
        if (r.method === "POST") {
          const input = await r.json();
          enabled = input.enabled;
          preview = input.previews_enabled;
        }
        return ok({ enabled, previews_enabled: preview });
      }
      if (r.method === "DELETE" && !suffix) {
        tag = undefined;
        return ok(null);
      }
      throw Error("unexpected route");
    },
    { preconnect: fetch.preconnect },
  );
  return {
    network,
    writes,
    calls,
    owner: () => tag,
    replace: () => {
      tag = "another-owner";
    },
    lose: () => {
      lost = true;
    },
    module: () => code,
  };
}
test("custom wildcard domains need no relay and invalid workers.dev settings refuse to start", () => {
  expect(relayLease({ PREVIEW_ORIGIN: "https://preview.example.net" }, id)).toBeUndefined();
  for (const host of [
    "https://other.test",
    "https://a.b.workers.dev",
    "https://acme.workers.dev:8443",
    "http://acme.workers.dev",
  ])
    expect(() => relayLease({ ...env, PREVIEW_ORIGIN: host }, id)).toThrow();
  expect(() => relayLease({ ...env, RELAY_TOKEN: "" }, id)).toThrow();
  expect(() => relayLease(env, "b-" + id.slice(2))).toThrow();
});
test("only a single named draft can reach the gateway, with no public version aliases", async () => {
  const f = account();
  await createRelay(env, lease, f.network);
  await createRelay(env, lease, f.network);
  expect(f.writes).toEqual(["PUT", "POST/subdomain"]);
  const { default: worker } = await import("data:text/javascript," + encodeURIComponent(f.module()));
  const host = "https://" + id + ".acme.workers.dev";
  const service = { GATEWAY: { fetch: (r: Request) => new Response(r.url) } };
  expect(await (await worker.fetch(new Request(host + "/asset"), service)).text()).toBe(host + "/asset");
  for (const origin of [
    "https://control.example.com",
    "https://v1-" + host.slice(8),
    host + ".evil.test",
    "http://" + host.slice(8),
  ])
    expect((await worker.fetch(new Request(origin + "/v1/" + id), service)).status).toBe(403);
  await deleteRelay(env, lease, f.network);
  await deleteRelay(env, lease, f.network);
  expect(f.writes).toEqual(["PUT", "POST/subdomain", "DELETE"]);
  expect(f.owner()).toBeUndefined();
});
test("a lost creation response can be reconciled, a replaced worker survives cleanup", async () => {
  const f = account();
  f.lose();
  await expect(createRelay(env, lease, f.network)).rejects.toThrow("upload response lost");
  expect(f.owner()).toBe(lease.tag);
  await createRelay(env, lease, f.network);
  expect(f.writes).toEqual(["PUT", "POST/subdomain"]);
  f.replace();
  await expect(createRelay(env, lease, f.network)).rejects.toThrow("Relay name in use");
  await deleteRelay(env, lease, f.network);
  expect(f.owner()).toBe("another-owner");
  expect(f.writes).toEqual(["PUT", "POST/subdomain"]);
});
test("a denied account lookup cannot trigger an upload", async () => {
  const denied = Object.assign(
    async (_path: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBeUndefined();
      return Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 404 });
    },
    { preconnect: fetch.preconnect },
  );
  await expect(createRelay(env, lease, denied)).rejects.toThrow("Relay API");
});
