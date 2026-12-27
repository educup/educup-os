import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@agenteschat/db";
import { studio } from "@agenteschat/engine";
import { authorize, connectApp, LOOPBACK, mcp, pkce, registerClient, requestIdOf, token } from "./ai-apps";
import { browser, createTestServer, ORIGIN, seedOrg, signUp } from "./harness";

test("one client can have three independent grants, scopes and token families in the same workspace", async () => {
  const t = await createTestServer({ env: { WORKSPACE_APPS: "true" } });
  try {
    const person = browser(t);
    await signUp(person, "owner@example.com");
    const { orgId } = await seedOrg(person);
    const [owner] = await t.db.select().from(schema.users).limit(1);
    if (!owner) throw Error("No owner");
    const appId = randomUUID();
    await studio.createProject(
      t.db,
      { orgId, userId: owner.id },
      {
        appId,
        name: "Leave",
        description: "Request time off",
        template: "leave",
        audience: "workspace",
        category: "People",
        backend: "static",
      },
    );
    const main = await connectApp(t, person, orgId);
    const { clientId } = main;
    const devResource = studio.resourceFor(ORIGIN);
    const businessResource = studio.resourceFor(ORIGIN, appId);
    const dev = await connectApp(t, person, orgId, { clientId, resource: devResource, access: "read" });
    const app = await connectApp(t, person, orgId, { clientId, resource: businessResource, access: "write" });
    const auth = (token: string, id?: string) => studio.authenticate(t.db, "Bearer " + token, ORIGIN, id);
    expect((await t.db.select().from(schema.appGrants)).map((g) => g.resource).sort()).toEqual([
      "",
      devResource,
      businessResource,
    ]);
    expect(await auth(main.access)).toBeNull();
    expect(await auth(dev.access, appId)).toBeNull();
    expect(await auth(app.access)).toBeNull();
    expect(await auth(app.access, randomUUID())).toBeNull();
    const developer = await auth(dev.access);
    expect(developer?.principal?.rights).toEqual(["source"]);
    expect((await auth(app.access, appId))?.principal?.rights).toContain("records");
    for (const x of [dev, app]) {
      expect((await mcp(t, x.access, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    }
    const exchange = (resource: string) =>
      token(t, { grant_type: "refresh_token", resource, client_id: clientId, refresh_token: app.refresh });
    expect((await exchange(devResource)).json.error).toEqual("invalid_target");
    expect((await exchange(ORIGIN + "/mcp")).json.error).toEqual("invalid_target");
    const fresh = await exchange(businessResource);
    expect(fresh.res.status).toBe(200);
    expect((await auth(String(fresh.json.access_token), appId))?.principal?.kind).toBe("oauth");
    const ask = async (resource: string) => {
      const { verifier, challenge } = pkce();
      const { location } = await authorize(t, {
        client_id: clientId,
        redirect_uri: LOOPBACK,
        response_type: "code",
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: "read write",
        state: "request",
        resource,
      });
      return { verifier, req: requestIdOf(location) };
    };
    const { req, verifier } = await ask(devResource);
    const display = await person("/api/app/authorize/" + req);
    const details = (await display.json()) as {
      request: { resource: string };
      workspaces: { externalAgents?: unknown[]; newPersonalAgent?: boolean }[];
    };
    expect(details.request.resource).toBe(devResource);
    expect(details.workspaces[0]?.externalAgents?.length ?? 0).toBe(0);
    expect(details.workspaces[0]?.newPersonalAgent).toBeUndefined();
    const allow = await person("/api/app/authorize/" + req, { json: { decision: "allow", orgId, access: "read" } });
    const code = new URL(((await allow.json()) as { redirectTo: string }).redirectTo).searchParams.get("code") ?? "";
    expect(
      (
        await token(t, {
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: clientId,
          redirect_uri: LOOPBACK,
          resource: businessResource,
        })
      ).json.error,
    ).toBe("invalid_target");
    const other = await ask(businessResource);
    expect(
      (
        await person("/api/app/authorize/" + other.req + "/agent", {
          json: { orgId, access: "write", newPersonalAgent: true },
        })
      ).status,
    ).toBe(403);
    const stale = await ask(studio.resourceFor(ORIGIN, randomUUID()));
    expect(
      (await person("/api/app/authorize/" + stale.req, { json: { decision: "allow", orgId, access: "write" } })).ok,
    ).toBe(false);
    expect((await ask(devResource + "-x")).req).toBe("");
    const disconnect = await t.app.request("/api/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, token: String(fresh.json.refresh_token) }).toString(),
    });
    expect(disconnect.ok).toBe(true);
    expect(await auth(String(fresh.json.access_token), appId)).toBeNull();
    expect((await auth(dev.access))?.principal?.rights).toEqual(["source"]);
    expect((await mcp(t, main.access, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(200);
  } finally {
    await t.close();
  }
}, 60000);
test("installations without Apps reject requests for either studio resource", async () => {
  const t = await createTestServer({ env: { WORKSPACE_APPS: "false" } });
  try {
    const r = await registerClient(t, { client_name: "test", redirect_uris: [LOOPBACK] });
    const { client_id } = (await r.json()) as { client_id: string };
    for (const resource of [studio.resourceFor(ORIGIN), studio.resourceFor(ORIGIN, randomUUID())]) {
      const { location } = await authorize(t, {
        client_id,
        redirect_uri: LOOPBACK,
        response_type: "code",
        code_challenge: pkce().challenge,
        code_challenge_method: "S256",
        scope: "read write",
        resource,
      });
      expect(requestIdOf(location)).toBe("");
    }
  } finally {
    await t.close();
  }
}, 60000);
