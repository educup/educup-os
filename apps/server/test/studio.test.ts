import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@agenteschat/db";
import { studio } from "@agenteschat/engine";
import { type Browser, browser, createTestServer, joinByInvitation, ORIGIN, seedOrg, signUp } from "./harness";

test("web and phone use one console. A workspace app runs without credentials for other apps, source access or a second login", async () => {
  const keys = await studio.rotateIssuer();
  const t = await createTestServer({
    env: {
      WORKSPACE_APPS: "true",
      WORKSPACE_APPS_ORIGIN: "https://apps.example.org",
      WORKSPACE_APPS_ISSUER_KEYS: JSON.stringify(keys),
    },
  });
  try {
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const { orgId } = await seedOrg(owner);
    const viewer = await joinByInvitation(t, owner, orgId, "viewer@example.com");
    const editor = await joinByInvitation(t, owner, orgId, "editor@example.com");
    const users = await t.db.select().from(schema.users);
    const user = (name: string) => String(users.find((u) => u.email === name + "@example.com")?.id);
    const appId = randomUUID(),
      draftId = randomUUID();
    const path = "/api/app/organizations/" + orgId + "/studio";
    const call = async (b: Browser, action: string, input: Record<string, unknown> = {}, status = 200) => {
      const res = await b(path, { json: { action, input } });
      if (res.status !== status) {
        const e = (await res.json().catch(() => null)) as { error?: { code: string } } | null;
        throw Error(`${action} expected ${status}, received ${res.status} ${e?.error?.code}`);
      }
      return ((await res.json()) as { result: Record<string, unknown> }).result;
    };
    const project = {
      appId,
      name: "Team leave",
      description: "A synthetic workflow",
      category: "Team",
      backend: "static",
      audience: "grants",
      template: "leave",
    };
    await call(viewer, "create", project, 403);
    await call(owner, "create", project);
    await call(owner, "settings", {
      appId,
      expected: 1,
      name: project.name,
      description: project.description,
      category: "Team",
      review: true,
      automatic: false,
      budgetCents: 0,
      audience: "grants",
      grants: [
        { kind: "user", id: user("editor"), rights: ["edit", "run"] },
        { kind: "user", id: user("viewer"), rights: ["run", "records"] },
      ],
    });
    const d = await call(editor, "new-draft", { appId, draftId, title: "Example" });
    const ref = { appId, draftId, expected: d.head };
    expect((await call(editor, "preview", ref)).environment).toBe("preview");
    const providers = (await call(owner, "catalog")).providers;
    expect(providers).toMatchObject({
      managedData: false,
      isolatedDevelopment: false,
      deployments: false,
      defaultFramework: "static",
    });
    expect(JSON.stringify(providers)).not.toContain(keys.active.d);
    await call(viewer, "jobs", { appId }, 403);
    await call(viewer, "bindings", { appId }, 403);
    await call(viewer, "bundle", { appId }, 403);
    await call(viewer, "domains", { appId }, 403);
    await call(viewer, "repository-options", {}, 403);
    const work = { ...ref, kind: "command", argv: ["bun", "test"], seconds: 10, key: randomUUID() };
    await call(viewer, "work", work, 404);
    const start = await call(editor, "work", work);
    expect(start.state).toBe("queued");
    expect((await call(editor, "work", work)).jobId).toBe(start.jobId);
    expect(
      await studio.workOnce(
        t.db,
        (org) => {
          expect(org).toBe(orgId);
          return studio.noProviders;
        },
        { orgId, appId },
      ),
    ).toMatchObject({ state: "blocked", code: "sandbox_setup" });
    const blocked = await call(editor, "jobs", { appId, jobId: start.jobId });
    expect(blocked.items).toMatchObject([{ code: "sandbox_setup" }]);
    expect(JSON.stringify(blocked)).not.toContain('"argv"');
    const preview = await t.app.request(ORIGIN + "/api/apps/preview", {
      method: "POST",
      headers: { origin: "https://wrong.example.org", authorization: "Bearer slv_" + "r".repeat(42) },
    });
    expect(preview.status).toBe(403);
    await call(viewer, "draft", { appId, draftId }, 404);
    await call(viewer, "download", { appId, revision: d.head }, 403);
    await call(editor, "manage", { ...ref, state: "submit" });
    const review = await call(owner, "review", ref);
    const decision = { ...ref, main: review.currentMain, digest: review.digest };
    await call(editor, "approve", decision, 403);
    await call(owner, "approve", decision);
    const { version } = await call(owner, "accept", decision);
    const job = await call(editor, "publish", { appId, expected: null, key: randomUUID(), version });
    const { jobs } = await call(owner, "releases", { appId });
    const first = (jobs as { approval: string }[])[0];
    const request = { appId, id: job.jobId, approve: true, approval: first?.approval };
    await call(editor, "publication", request, 403);
    const { releaseId } = await call(owner, "publication", request);
    expect(releaseId).toBeString();
    const catalog = await call(viewer, "catalog");
    expect(catalog.items).toMatchObject([{ appId, releaseId }]);
    expect(JSON.stringify(catalog)).not.toContain(String(version));
    const link = { appId, releaseId, origin: ORIGIN, embedded: true };
    const { code } = await call(viewer, "launch", link);
    const pass = { orgId, appId, code, environment: "production" };
    await call(editor, "exchange", pass, 403);
    const { token } = await call(viewer, "exchange", pass);
    await call(viewer, "exchange", pass, 403);
    const h = { appId, token };
    const info = await call(viewer, "runtime", h);
    expect(info).toMatchObject({
      name: project.name,
      permissions: ["data", "identity", "directory", "notifications"],
      teams: [],
      releaseId,
    });
    expect(JSON.stringify(info)).not.toContain(String(token));
    await call(editor, "runtime", h, 403);
    const data = await call(viewer, "call", {
      ...h,
      input: { operation: "request_leave", args: { title: "Visit", days: 5 }, requestKey: randomUUID() },
    });
    expect(data.status).toBe("approval");
    const [receipt] = (await call(viewer, "receipts", { appId })) as unknown as {
      receiptId: string;
      approval: string;
    }[];
    if (!receipt) throw Error("Missing receipt");
    await call(viewer, "confirm", { appId, id: receipt.receiptId, approval: receipt.approval, approve: true });
    const read = await call(viewer, "call", { ...h, input: { operation: "list_requests", args: {} } });
    expect(read.result).toMatchObject({ items: [{ fields: { title: "Visit", days: 5 } }] });
    await call(viewer, "exit", h);
    await call(viewer, "runtime", h, 403);
    const origin = "https://" + appId + ".apps.example.org";
    const remote = await call(viewer, "launch", { ...link, embedded: false, origin });
    const route = "/api/apps/run/" + orgId + "/" + appId;
    const post = (action: string, body: unknown, access?: string, from = origin, cookie = false) =>
      t.app.request(route + "/" + action, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: from,
          ...(cookie ? { cookie: "not-a-session=1" } : {}),
          ...(access ? { authorization: "Bearer " + access } : {}),
        },
        body: JSON.stringify(body),
      });
    const exchange = { code: remote.code };
    expect((await post("exchange", exchange, undefined, origin, true)).status).toBe(403);
    expect((await post("exchange", exchange, undefined, "https://different.example.org")).status).toBe(403);
    const result = await post("exchange", exchange);
    expect(result.status).toBe(200);
    expect(result.headers.get("access-control-allow-origin")).toBe(origin);
    expect(result.headers.get("access-control-allow-credentials")).toBeNull();
    const {
      result: { token: bearer },
    } = (await result.json()) as { result: { token: string } };
    const [artifact] = await t.db.select({ digest: schema.studioVersions.digest }).from(schema.studioVersions);
    const key = { digest: artifact?.digest, key: "index.html" };
    expect((await post("serving", key)).status).toBe(403);
    expect((await post("serving", key, bearer)).status).toBe(200);
    expect((await post("serving", { ...key, digest: "0".repeat(64) }, bearer)).status).toBe(404);
    expect((await post("serving", { ...key, key: "AGENTS.md" }, bearer)).status).toBe(404);
    expect((await post("serving", key, bearer, "https://different.example.org")).status).toBe(403);
    const opened = await post("context", {}, bearer);
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ result: { appId, releaseId } });
    expect((await post("context", {}, bearer, "https://other.example.com")).status).toBe(403);
    expect((await post("close", {}, bearer)).status).toBe(200);
    expect((await post("context", {}, bearer)).status).toBe(403);
    const issuer = "/api/apps/identity/" + orgId + "/" + appId + "/production/.well-known/";
    const jwks = await t.app.request(issuer + "jwks.json");
    expect(await jwks.text()).not.toContain(keys.active.d);
    expect(jwks.status).toBe(200);
    await call(owner, "archive", { appId, expected: 2 });
    expect((await post("serving", key, bearer)).status).toBe(404);
    await call(viewer, "context", { appId }, 404);
    expect((await call(viewer, "catalog")).items).toHaveLength(0);
  } finally {
    await t.close();
  }
}, 60000);
test("Apps off leaves existing installations without a console, runtime or issuer", async () => {
  const t = await createTestServer();
  try {
    const person = browser(t);
    await signUp(person, "owner@example.com");
    const { orgId } = await seedOrg(person);
    expect((await person("/api/app/organizations/" + orgId + "/studio", { json: { action: "catalog" } })).status).toBe(
      404,
    );
    const target = orgId + "/" + randomUUID();
    expect((await t.app.request("/api/apps/run/" + target + "/exchange", { method: "POST" })).status).toBe(404);
    expect((await t.app.request("/api/apps/identity/" + target + "/production/.well-known/jwks.json")).status).toBe(
      404,
    );
  } finally {
    await t.close();
  }
}, 60000);

test("an internal profile sets ceilings without granting a budget, a repository or public delivery", async () => {
  const t = await createTestServer({ env: { WORKSPACE_APPS: "true" } });
  try {
    const owner = browser(t);
    await signUp(owner, "owner@internal.example");
    const { orgId } = await seedOrg(owner);
    const member = await joinByInvitation(t, owner, orgId, "member@internal.example");
    const sandbox = {
      token: "x".repeat(46),
      controlOrigin: "https://control.example.net",
      previewOrigin: "https://acme.workers.dev",
    };
    const rates = { domain: 0, build: 2, sandbox: 5, deploy: 0, backend: 0 };
    t.config.WORKSPACE_APPS_PROVIDERS = JSON.stringify({
      [orgId]: { internalOnly: true, monthlyLimitCents: 4500, rates, sandbox },
    });
    const call = async (b: Browser, action: string, input: object = {}) =>
      b("/api/app/organizations/" + orgId + "/studio", { json: { action, input } });
    const read = async (b: Browser) => {
      const r = await call(b, "catalog");
      expect(r.status).toBe(200);
      const { result } = (await r.json()) as { result: Record<string, unknown> };
      expect(JSON.stringify(result)).not.toContain(sandbox.token);
      expect(result.providers).toMatchObject({
        internalOnly: true,
        isolatedDevelopment: true,
        deployments: false,
        managedData: false,
        defaultFramework: "static",
        rates,
      });
      return result;
    };
    const initial = await read(owner);
    expect(initial).toMatchObject({
      hostLimitCents: 4500,
      policy: { budgetCents: 0, installationId: null, automatic: false },
    });
    const guest = await read(member);
    expect(guest.policy).toBeUndefined();
    expect(guest.hostLimitCents).toBeUndefined();
    const policy = {
      expected: 0,
      membersCreate: false,
      appLimit: 10,
      budgetCents: 4500,
      review: true,
      automatic: false,
      installationId: null,
      repositoryOwner: null,
      region: "auto",
    };
    expect((await call(member, "policy", policy)).status).toBe(403);
    expect((await call(owner, "policy", { ...policy, budgetCents: 4501 })).status).toBe(400);
    expect((await call(owner, "policy", policy)).status).toBe(200);
    const input = {
      appId: randomUUID(),
      name: "Internal",
      category: "Test",
      description: "Example",
      backend: "static",
      template: "blank",
      audience: "workspace",
    };
    for (const action of ["plan", "create"]) {
      for (const change of [{ audience: "public" }, { audience: "hybrid" }, { backend: "managed" }]) {
        expect((await call(owner, action, { ...input, ...change })).status).toBe(403);
      }
    }
    expect((await call(owner, "create", input)).status).toBe(200);
    expect(
      (
        await call(owner, "settings", {
          ...input,
          template: undefined,
          backend: undefined,
          expected: 1,
          budgetCents: 10,
          grants: [],
          automatic: false,
          review: true,
          audience: "public",
        })
      ).status,
    ).toBe(403);
    const seen = (await read(owner)).items;
    expect(seen).toMatchObject([{ appId: input.appId, audience: "workspace" }]);
  } finally {
    await t.close();
  }
}, 20000);
