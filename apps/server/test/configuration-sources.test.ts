import { expect, test } from "bun:test";
import { configuration } from "@agenteschat/engine";
import { browser, createTestServer, listen, seedOrg, signUp } from "./harness";

test("a scoped source publisher cannot administer the connection or cross the session boundary", async () => {
  const t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  try {
    const user = browser(t);
    await signUp(user, "owner@example.com");
    const { orgId } = await seedOrg(user);
    const root = "/api/app/organizations/" + orgId + "/configuration-sources";
    const api = "/api/v1/configuration-sources";
    const created = await user(root, { json: { name: "Notebook" } });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const rev = await user(root + "/" + id + "/credentials", { json: { scopes: [...configuration.configScopes] } });
    expect(rev.status).toBe(201);
    expect(rev.headers.get("cache-control")).toContain("no-store");
    const { token } = (await rev.json()) as { token: string };
    const bearer = { authorization: "Bearer " + token };
    const read = await user(api + "/" + id + "/status", { headers: bearer });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ revision: 0 });
    expect((await user(api + "/" + id + "/review", { headers: bearer, json: {} })).status).toBe(403);
    expect((await user(api + "/" + id + "/credentials", { headers: bearer, method: "DELETE" })).status).toBe(403);
    expect((await user(api + "/" + id + "/plan", { json: {} })).status).toBe(401);
    expect((await user(api + "/" + id + "/status", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await user(api, { headers: { "X-Organization-Id": orgId } })).status).toBe(200);
    expect(
      (
        await user(api + "/" + id, {
          method: "DELETE",
          origin: "https://bad.example.org",
          headers: { "X-Organization-Id": orgId },
          json: { baseRevision: 0, confirm: true },
        })
      ).status,
    ).toBe(403);
    const local = await user(api + "/" + id + "/plan", {
      headers: bearer,
      json: {
        baseRevision: 0,
        revision: "demo",
        schemaVersion: "1.0",
        mode: "delta",
        resources: [{ kind: "mcp-server", id: "report", command: "report", transport: "stdio", platforms: ["linux"] }],
      },
    });
    expect(local.status).toBe(200);
    const { planId, manifestDigest } = (await local.json()) as { planId: string; manifestDigest: string };
    const details = await user(root + "/" + id + "/plans/" + planId + "?resource=mcp-server%3Areport");
    expect(await details.json()).toMatchObject({ before: null, after: { spec: { id: "report" } } });
    const json = { planId, manifestDigest, baseRevision: 0 };
    const headers = { ...bearer, "Idempotency-Key": crypto.randomUUID() };
    expect((await user(api + "/" + id + "/apply", { json, headers })).status).toBe(409);
    expect((await user(root + "/" + id + "/review", { json: { planId, manifestDigest } })).status).toBe(200);
    const commit = await user(api + "/" + id + "/apply", { json, headers });
    expect(await commit.json()).toEqual({ status: "applied", revision: 1 });
    const catalog = await user(api + "/" + id + "/resources", { headers });
    const listed = (await catalog.json()) as { items: { resourceId: string }[] };
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain("command");
    expect((await user(root + "/" + id + "/credentials", { method: "DELETE" })).status).toBe(200);
    expect((await user(api + "/" + id + "/status", { headers })).status).toBe(401);
  } finally {
    await t.close();
  }
}, 30000);

// Exercise the public examples. An independent client can be supplied to run the same suite unchanged.
// It receives a disposable loopback server, a fresh source ID and an expiring token.
const client = process.env.EDUCUP_CONFIGURATION_TEST_CLIENT;
test("third-party publisher completes a round trip without sharing application credentials", async () => {
  const t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const http = listen(t);
  try {
    const user = browser(t);
    await signUp(user, "owner@example.com");
    const { orgId } = await seedOrg(user);
    const root = "/api/app/organizations/" + orgId + "/configuration-sources";
    const { id } = (await (await user(root, { json: { name: "Temporary" } })).json()) as { id: string };
    const { token } = (await (
      await user(root + "/" + id + "/credentials", { json: { scopes: [...configuration.configScopes], days: 1 } })
    ).json()) as { token: string };
    if (!token) throw new Error("Missing test credential");
    const dir = import.meta.dir + "/../../../docs/configuration-sources/examples/";
    const publishers = client
      ? [[client]]
      : [
          [process.execPath, dir + "publish.ts"],
          ...(Bun.which("python3") ? [["python3", dir + "publish.py"]] : []),
          ...(["bash", "jq", "curl", "openssl"].every((cmd) => Bun.which(cmd)) ? [["bash", dir + "publish.sh"]] : []),
        ];
    const publish = async () => {
      for (const publisher of publishers) {
        const job = Bun.spawn([...publisher, "http://127.0.0.1:" + http.port, id], {
          env: { HOME: process.env.HOME, PATH: process.env.PATH, EDUCUP_SOURCE_TOKEN: token },
          stdout: "ignore",
          stderr: "ignore",
        });
        expect({ client: publisher.at(-1)?.split("/").at(-1), code: await job.exited }).toMatchObject({ code: 0 });
      }
    };
    await publish();
    const catalog = async () =>
      (await (await user(root + "/" + id + "/resources?limit=100")).json()) as {
        items: { version: number; kind: string }[];
      };
    const initial = await catalog();
    expect(initial.items.length).toBeGreaterThan(0);
    expect(initial.items.every((r) => r.version === 1)).toBe(true);
    console.info("contract test resources", initial.items.length);
    await publish();
    const final = await catalog();
    expect(final.items.length).toBe(initial.items.length);
    expect(final.items.every((r) => r.version === 1)).toBe(true);
    const history = (await (await user(root + "/" + id + "/history")).json()) as { items: unknown[] };
    expect(history.items.length).toBe(1);
  } finally {
    http.stop(true);
    await t.close();
  }
}, 90000);
