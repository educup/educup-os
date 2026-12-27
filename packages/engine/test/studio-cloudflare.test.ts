import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cloudflareHosting, ownerTag, workerName } from "../src/studio/cloudflare";
import { edgeProgram } from "../src/studio/edge";
import { fingerprint } from "../src/studio/source";

const config = { account: "1".repeat(32), token: "t".repeat(44), zone: "2".repeat(32), customHostnames: true };
const scope = { orgId: randomUUID(), appId: randomUUID() };
const env = { serviceOrigin: "https://apps.example.net", publicUrl: "https://chat.example.org" };
const origin = "https://" + scope.appId + ".apps.example.net";
const files = { "index.html": "<h1>one</h1>", "only-me.txt": "protected", "base.css": "body{}" };
const manifest = { entry: "index.html", publicRoutes: ["index.html", "base.css"] };
const input = { manifest, files, digest: fingerprint(files), audience: "hybrid" as const, key: randomUUID() };
test("a standalone worker serves only registered public files, keeps its cookie out of application JavaScript and checks every internal request", async () => {
  const js = edgeProgram({
    ...scope,
    identity: "fixture",
    origin: env.publicUrl,
    digest: input.digest,
    entry: "index.html",
    publicRoutes: manifest.publicRoutes,
    paths: Object.keys(files),
    audience: "hybrid",
  });
  const exports = await import(
    "data:text/javascript;base64," +
      Buffer.from("let fetch;export function setFetch(v){fetch=v}\n" + js).toString("base64")
  );
  let active = true;
  const token = "sls_" + "a".repeat(43),
    cookie = "__Host-workspace_session=" + token;
  const calls: string[] = [];
  exports.setFetch(async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    expect(request.headers.get("origin")).toBe(origin);
    expect(request.headers.get("cookie")).toBeNull();
    const path = new URL(url).pathname.split("/").at(-1);
    calls.push(path ?? "");
    const auth = request.headers.get("authorization");
    if (path === "exchange") return Response.json({ result: { token } });
    if (!active) return new Response(null, { status: 403 });
    const body = (await request.json()) as { key: string };
    if (["only-me.txt"].includes(body.key) && auth !== "Bearer " + token) return new Response(null, { status: 401 });
    return Response.json({ result: { allowed: true } });
  });
  const assets = {
    ASSETS: {
      fetch: (req: Request) => {
        const key = new URL(req.url).pathname.slice(1);
        return new Response(key === "_workspace_asset.txt" ? input.digest : files[key as keyof typeof files], {
          headers: { "content-type": "text/plain" },
        });
      },
    },
  };
  const run = (path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Response> =>
    exports.default.fetch(
      new Request(origin + path, {
        headers,
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
      }),
      assets,
    );
  expect((await run("/_workspace/version")).status).toBe(200);
  expect(await (await run("/_workspace/asset")).text()).toBe(input.digest);
  expect(await (await run("/")).text()).toBe(files["index.html"]);
  expect((await run("/only-me.txt")).status).toBe(401);
  expect((await run("/unknown")).status).toBe(404);
  expect(
    (
      await run(
        "/_workspace/call",
        { origin: "https://elsewhere.example.net", cookie, "content-type": "application/json" },
        {},
      )
    ).status,
  ).toBe(403);
  const exchange = await run(
    "/_workspace/exchange",
    { origin, "content-type": "application/json" },
    { code: "one-time" },
  );
  expect(exchange.status).toBe(204);
  expect(await exchange.text()).toBe("");
  expect(exchange.headers.get("set-cookie")).toContain("Secure; HttpOnly; SameSite=Strict");
  expect((await run("/only-me.txt", { cookie: cookie + "; " + cookie })).status).toBe(401);
  expect(await (await run("/only-me.txt", { cookie })).text()).toBe("protected");
  expect((await run("/_workspace/call", { origin, cookie, "content-type": "application/json" }, {})).status).toBe(200);
  active = false;
  expect((await run("/only-me.txt", { cookie })).status).toBe(403);
  expect((await run("/")).status).toBe(403);
  expect(calls).toEqual(["serving", "exchange", "serving", "call", "serving", "serving"]);
});

function cloud() {
  let current = "initial",
    unrelated = false,
    inconsistent = false,
    liveChecks = 0,
    declines = 0,
    assigned = 0,
    uploaded = 0;
  const versions = [{ id: "initial", annotations: { "workers/tag": "initial", "workers/message": "initial" } }];
  const routes: { id: string; pattern: string; script: string }[] = [];
  const prefix = "/client/v4/accounts/" + config.account + "/workers";
  const script = prefix + "/scripts/" + workerName(scope);
  const pending: string[] = [];
  let custom: Record<string, unknown> | null = null;
  const reply = (result: unknown) => Response.json({ success: true, result });
  const fake = async (url: string, init: RequestInit) => {
    const dest = new URL(url);
    const req = new Request(url, init);
    const path = dest.pathname;
    if (dest.origin === origin) {
      expect(req.headers.get("authorization")).toBeNull();
      liveChecks++;
      const active = versions.find((v) => v.id === current);
      if (liveChecks === 1 || inconsistent) return new Response("previous");
      return new Response(active?.annotations["workers/message"]);
    }
    if (dest.origin !== "https://api.cloudflare.com") throw new Error("unexpected origin");
    const upload = path === prefix + "/assets/upload";
    expect(req.headers.get("authorization")).toBe("Bearer " + (upload ? "bucket-token" : config.token));
    if (path === script + "/settings") return reply({ tags: [unrelated ? "different" : ownerTag(scope)] });
    if (path === script + "/subdomain") return reply({ enabled: false, previews_enabled: false });
    if (path === script + "/deployments") {
      if (req.method === "GET")
        return reply({ deployments: [{ id: "deployment", versions: [{ percentage: 100, version_id: current }] }] });
      const body = (await req.json()) as { versions: { version_id: string; percentage: number }[] };
      expect(body.versions[0]?.percentage).toBe(100);
      current = body.versions[0]?.version_id ?? "";
      assigned++;
      return reply({ id: "deployment" });
    }
    if (path === script + "/assets-upload-session") {
      const data = (await req.json()) as { manifest: Record<string, { hash: string }> };
      const keys = Object.keys(data.manifest);
      expect(keys).toContain("/_workspace_asset.txt");
      for (const k of keys) expect(k.startsWith("/")).toBe(true);
      pending.push(...Object.values(data.manifest).map((item) => item.hash));
      return reply({ jwt: "bucket-token", buckets: [pending.slice(0, 2), pending.slice(2)] });
    }
    if (upload) {
      const data = await req.formData();
      for (const [key, value] of data) {
        expect(pending).toContain(key);
        pending.splice(pending.indexOf(key), 1);
        expect(value instanceof File).toBe(true);
      }
      return reply(pending.length ? {} : { jwt: "complete" });
    }
    if (path === script + "/versions") {
      if (req.method === "GET") return reply({ items: versions });
      const form = await req.formData();
      const meta = JSON.parse(String(form.get("metadata")));
      expect(meta.assets.jwt).toBe("complete");
      expect(meta.assets.config.run_worker_first).toBe(true);
      expect(meta.bindings).toEqual([{ type: "assets", name: "ASSETS" }]);
      const mod = form.get("index.mjs");
      if (!mod || typeof mod === "string") throw new Error("missing edge module");
      expect(await mod.text()).not.toContain(config.token);
      const v = { id: randomUUID(), annotations: meta.annotations };
      uploaded++;
      versions.push(v);
      return reply(v);
    }
    if (path.startsWith(script + "/versions/")) return reply(versions.find((v) => v.id === path.split("/").pop()));
    if (path.endsWith("/workers/routes")) {
      if (req.method === "GET") return reply(routes);
      const data = (await req.json()) as { pattern: string; script: string };
      const row = { ...data, id: randomUUID() };
      routes.push(row);
      return reply(row);
    }
    if (path.includes("/workers/routes/") && req.method === "DELETE") {
      const found = routes.findIndex((r) => r.id === path.split("/").pop());
      if (found < 0) throw new Error("Unexpected route");
      routes.splice(found, 1);
      return reply({});
    }
    if (path.endsWith("/custom_hostnames")) {
      if (req.method === "GET") return reply(custom ? [custom] : []);
      const data = (await req.json()) as Record<string, unknown>;
      custom = { ...data, id: "hostname1", ssl: { status: "active" }, status: "active" };
      return reply(custom);
    }
    if (path.endsWith("/custom_hostnames/hostname1")) {
      if (req.method === "GET") return reply(custom);
      if (req.method === "DELETE") {
        custom = null;
        return reply({});
      }
    }
    declines++;
    return new Response(null, { status: 401 });
  };
  const api = cloudflareHosting(config, { ...env, fetcher: fake as unknown as typeof fetch, delay: async () => {} });
  return {
    api,
    summary: () => ({ current, uploaded, assigned, liveChecks, declines, custom, routes }),
    change: () => {
      unrelated = true;
    },
    break: () => {
      inconsistent = true;
    },
  };
}

test("asset uploads use scoped bucket tokens, pin the exact version, wait for propagation and reuse on retry", async () => {
  const c = cloud();
  const guard = async () => {};
  const first = await c.api.deploy(scope, input, guard);
  expect(first.verified).toBe(true);
  expect(c.summary()).toMatchObject({ assigned: 1, uploaded: 1, liveChecks: 6, declines: 0 });
  const again = await c.api.deploy(scope, input, guard);
  expect(again.deployment).toBe(first.deployment);
  expect(c.summary().assigned).toBe(1);
  expect(c.summary().uploaded).toBe(1);
  const secondFiles = { ...files, "index.html": "<b>Second</b>" };
  const second = await c.api.deploy(
    scope,
    { ...input, files: secondFiles, digest: fingerprint(secondFiles), key: randomUUID(), previous: first.deployment },
    guard,
  );
  const restored = await c.api.deploy(
    scope,
    { ...input, restore: first.deployment, previous: second.deployment, key: randomUUID() },
    guard,
  );
  expect(restored.deployment).toBe(first.deployment);
  expect(c.summary()).toMatchObject({ assigned: 3, uploaded: 2 });
  c.break();
  await expect(
    c.api.deploy(
      scope,
      { ...input, files: secondFiles, digest: fingerprint(secondFiles), previous: first.deployment, key: randomUUID() },
      guard,
    ),
  ).rejects.toThrow("cloudflare_restored");
  expect(c.summary().current).toBe(first.deployment);
  c.change();
  await expect(c.api.deploy(scope, input, guard)).rejects.toThrow("cloudflare_changed");
});
test("hostnames are claimed and detached only with matching ownership and proof", async () => {
  const c = cloud();
  const guard = async () => {};
  const claim = { hostname: "customer.example.org", challenge: "custom-verification" };
  await expect(c.api.domain(scope, { ...claim, action: "connect" }, guard)).rejects.toThrow("hosted_release_required");
  expect(c.summary().custom).toBeNull();
  const { deployment } = await c.api.deploy(scope, input, guard);
  const domain = { ...claim, deployment };
  await expect(c.api.domain(scope, { ...domain, deployment: "old", action: "connect" }, guard)).rejects.toThrow(
    "cloudflare_changed",
  );
  const connected = await c.api.domain(scope, { ...domain, action: "connect" }, guard);
  expect(connected.state).toBe("active");
  const customer = { pattern: claim.hostname + "/*", script: workerName(scope) };
  expect(c.summary().routes).toContainEqual(expect.objectContaining(customer));
  await c.api.domain(scope, { ...domain, action: "verify", providerId: connected.providerId }, guard);
  expect(c.summary().routes).toHaveLength(2);
  await expect(
    c.api.domain(
      { ...scope, appId: randomUUID() },
      { ...domain, action: "detach", providerId: connected.providerId },
      guard,
    ),
  ).rejects.toThrow("cloudflare_changed");
  expect(c.summary().custom).not.toBeNull();
  await c.api.domain(scope, { ...domain, action: "detach", providerId: connected.providerId }, guard);
  expect(c.summary().custom).toBeNull();
  expect(c.summary().routes).toHaveLength(1);
  expect(c.summary().routes[0]?.pattern).toBe(new URL(origin).hostname + "/*");
});
test("a customer route rebound by an operator blocks activation and survives detach", async () => {
  const c = cloud();
  const guard = async () => {};
  const { deployment } = await c.api.deploy(scope, input, guard);
  const domain = { hostname: "external.example.org", challenge: "proof", deployment };
  const saved = await c.api.domain(scope, { ...domain, action: "connect" }, guard);
  const route = c.summary().routes.find((r) => r.pattern === domain.hostname + "/*");
  if (!route) throw new Error("Missing customer route");
  route.script = "another-script";
  const observed = { ...domain, providerId: saved.providerId };
  await expect(c.api.domain(scope, { ...observed, action: "verify" }, guard)).rejects.toThrow("cloudflare_changed");
  await c.api.domain(scope, { ...observed, action: "detach" }, guard);
  expect(c.summary().routes).toContainEqual(route);
  expect(c.summary().custom).toBeNull();
});
test("Workers Builds starts at the accepted GitHub commit, waits without a second paid build and refuses auto-deploy triggers", async () => {
  const worker = "a".repeat(32),
    tokenId = randomUUID(),
    triggerId = randomUUID(),
    command = "bun test && bun run build";
  const options = {
    ...config,
    buildAccount: { worker, githubOwner: "company", githubOwnerId: "77", tokenId, command },
  };
  const repo = {
    provider_account_name: "company",
    repo_id: "23",
    repo_name: "app",
    provider_type: "github",
    repo_connection_uuid: randomUUID(),
  };
  const git = {
    repoId: "23",
    branch: "main",
    gitSha: "3".repeat(40),
    repository: "company/app",
    installationId: "123",
  };
  const trigger = {
    trigger_uuid: triggerId,
    external_script_id: worker,
    build_command: command,
    deploy_command: "true",
    build_token_uuid: tokenId,
    repo_connection: repo,
  };
  const record = {
    trigger,
    build_uuid: randomUUID(),
    status: "running",
    build_outcome: "",
    build_trigger_metadata: {
      ...repo,
      build_token_uuid: tokenId,
      build_command: command,
      deploy_command: "true",
      commit_hash: git.gitSha,
    },
  };
  let started = 0,
    registered = 0;
  const respond = (result: unknown) => Response.json({ result, success: true });
  const fake = async (url: string, init: RequestInit) => {
    const msg = new Request(url, init);
    const route = new URL(url).pathname;
    if (route.endsWith("/repos/connections")) {
      const body = (await msg.json()) as { provider_account_id: string };
      expect(msg.method).toBe("PUT");
      expect(body.provider_account_id).toBe("77");
      return respond(repo);
    }
    if (route.endsWith("/triggers")) {
      if (msg.method === "GET") return respond(registered ? [trigger] : []);
      const body = await msg.json();
      expect(body).toMatchObject({
        branch_excludes: ["*"],
        deploy_command: "true",
        external_script_id: worker,
        build_token_uuid: tokenId,
      });
      registered++;
      return respond(trigger);
    }
    if (route.endsWith("/builds")) {
      if (msg.method === "GET") return respond(started ? [record] : []);
      expect(await msg.json()).toEqual({ commit_hash: git.gitSha });
      started++;
      return respond(record);
    }
    if (route.endsWith("/builds/" + record.build_uuid)) return respond(record);
    throw new Error("Unexpected request");
  };
  const hosting = cloudflareHosting(options, { ...env, fetcher: fake as unknown as typeof fetch });
  const run = (canStart = true) =>
    hosting.verifySource?.(git, async () => {}, canStart) ?? Promise.reject(new Error("verification unavailable"));
  await expect(run()).rejects.toThrow("build_running");
  await expect(run(false)).rejects.toThrow("build_running");
  record.status = "stopped";
  record.build_outcome = "success";
  expect(await run(false)).toBe(record.build_uuid);
  expect(started).toBe(1);
  expect(registered).toBe(1);
  record.build_outcome = "fail";
  await expect(run()).rejects.toThrow("build_failed");
  trigger.deploy_command = "cf deploy";
  await expect(run()).rejects.toThrow("build_policy");
});
