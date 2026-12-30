import { expect, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import { supportDesk } from "@agenteschat/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

test("Intercom OAuth is bound to the browser and workspace, webhooks require a signature and inbox grants are checked on direct HTTP requests", async () => {
  const requests: string[] = [];
  const secret = randomUUID();
  const http = (async (input: string, options: RequestInit) => {
    const u = new URL(input);
    requests.push(u.pathname);
    if (u.origin !== "https://api.intercom.io" || options.redirect !== "error") throw new Error("Unexpected provider");
    if (u.pathname === "/auth/eagle/token") return Response.json({ access_token: "synthetic-token" });
    if (new Headers(options.headers).get("Authorization") !== "Bearer synthetic-token")
      return new Response(null, { status: 401 });
    const me = { id: "7", has_inbox_seat: true, name: "Demo" };
    if (u.pathname === "/me") return Response.json({ ...me, app: { id_code: "support", name: "Example" } });
    if (u.pathname === "/teams") return Response.json({ teams: [{ id: "1", name: "Support" }] });
    if (u.pathname === "/admins") return Response.json({ admins: [me] });
    if (u.pathname === "/conversations/search")
      return Response.json({
        total_count: 1,
        conversations: [
          {
            id: "44",
            title: "Restricted",
            updated_at: Math.floor(Date.now() / 1000),
            state: "open",
            team_assignee_id: 1,
          },
        ],
        pages: {},
      });
    throw new Error("Unexpected call");
  }) as typeof fetch;
  const s = await createTestServer({
    env: { SUPPORT_INTERCOM_CLIENT_ID: "fixture", SUPPORT_INTERCOM_CLIENT_SECRET: secret },
    http,
  });
  try {
    const b = browser(s);
    const { user } = (await (await signUp(b, "support@example.com")).json()) as { user: { id: string } };
    const { orgId } = await seedOrg(b);
    const other = await joinByInvitation(s, b, orgId, "other@example.com");
    const path = "/api/app/organizations/" + orgId + "/support-desk";
    const post = (suffix: string, json: unknown) => b(path + suffix, { method: "POST", json });
    expect((await browser(s)(path)).status).toBe(401);
    const first = await b(path);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ manage: true, items: [], oauth: true });
    expect(
      (await other(path + "/oauth", { method: "POST", json: { region: "us", purpose: "workspace" } })).status,
    ).toBe(403);
    const signIn = await post("/oauth", { region: "us", purpose: "workspace" });
    const url = new URL(((await signIn.json()) as { url: string }).url);
    expect(url.origin).toBe("https://app.intercom.com");
    const state = url.searchParams.get("state");
    const callback = "/api/app/support/oauth/callback?code=example&state=" + state;
    expect((await other(callback)).status).toBe(404);
    expect(requests).toHaveLength(0);
    expect((await b(callback)).status).toBe(200);
    expect((await b(callback)).status).toBe(404);
    expect(requests).toEqual(["/auth/eagle/token", "/me", "/teams", "/admins"]);
    const config = (await (await b(path)).json()) as { items: Array<{ connectionId: string; enabled: boolean }> };
    expect(JSON.stringify(config)).not.toContain("synthetic-token");
    if (!config.items[0]) throw new Error("OAuth callback did not create the account");
    const { connectionId, enabled } = config.items[0];
    expect(enabled).toBe(false);
    const body = {
      connectionId,
      label: "Demo inbox",
      retentionDays: 30,
      settings: {
        mappings: [{ userId: user.id, providerAdminId: "7", queueIds: ["team:1"], grants: ["read", "triage"] }],
        writes: true,
        conversationActionsOnly: true,
        draftDailyLimit: 300,
        historyDays: 2,
      },
      revision: 1,
      enabled: true,
      replySlaMinutes: null,
    };
    const preview = await post("/preview", body);
    expect(preview.status).toBe(200);
    const { token } = (await preview.json()) as { token: string };
    expect((await other(path + "/apply", { method: "POST", json: { token } })).status).toBe(403);
    expect((await post("/apply", { token })).status).toBe(200);
    expect((await post("/apply", { token })).status).toBe(409);
    const overview = "/api/app/organizations/" + orgId + "/overview";
    expect(await (await b(overview)).json()).toMatchObject({ support: true });
    const hidden = await other(overview);
    expect(hidden.status).toBe(200);
    expect(((await hidden.json()) as { support?: boolean }).support).toBeFalsy();
    const key = "/" + connectionId;
    expect((await other(path + key + "/queue", { method: "POST", json: {} })).status).toBe(404);
    expect((await other(path + key + "/health")).status).toBe(403);
    const deps = { db: s.db, http, publicUrl: s.config.PUBLIC_URL, keyWrappers: [s.adapters.keyWrapper] };
    expect(await supportDesk.runSupportSync(deps)).toBe(true);
    const queue = await post(key + "/queue", {});
    expect(queue.headers.get("cache-control")).toContain("no-store");
    expect(await queue.json()).toMatchObject({ items: [{ externalId: "44", title: "Restricted" }] });
    expect(await (await b(path + key + "/health")).json()).toMatchObject({
      drafts: { daily: 300, monthlyCents: 500 },
    });
    const request = { id: randomUUID(), externalId: "44", version: 1, action: { kind: "tag", id: "green" } };
    const reads = requests.length;
    const timeline = path + key + "/profile-activity?externalId=44&version=1&contact=42&kind=notes";
    // Read access is indistinguishable from a missing profile without the contact grant.
    expect((await b(timeline)).status).toBe(404);
    expect((await other(timeline)).status).toBe(404);
    expect(
      (await post(key + "/review", { ...request, action: { kind: "profileNoteDelete", contact: "42", id: "456" } }))
        .status,
    ).toBe(404);
    expect((await post(key + "/review", request)).status).toBe(403);
    expect((await post(key + "/execute", { request, confirmation: token })).status).toBe(403);
    expect(requests).toHaveLength(reads);
    const denied = await other(path + key + "/detail?externalId=44&version=1");
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain("Restricted");
    const raw = JSON.stringify({
      id: "event",
      app_id: "support",
      topic: "conversation.admin.replied",
      created_at: Math.floor(Date.now() / 1000),
      data: { item: { id: "44" } },
    });
    const signed = (sig: string) =>
      s.app.request("/api/support/intercom/" + connectionId, {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature": sig },
        body: raw,
      });
    const signature = "sha1=" + createHmac("sha1", secret).update(raw).digest("hex");
    expect((await signed("sha1=" + "0".repeat(40))).status).toBe(404);
    expect(await (await signed(signature)).json()).toMatchObject({ accepted: true, queued: true });
    expect(await (await signed(signature)).json()).toMatchObject({ accepted: true, queued: false });
    const session = (await (await other("/api/auth/get-session")).json()) as { user: { id: string } };
    const setup = {
      ...body,
      revision: 2,
      settings: {
        ...body.settings,
        service: { automatic: true, first: 15, next: 30, resolution: 1440, capacity: 10 },
        conversationActionsOnly: false,
        mappings: [
          { ...body.settings.mappings[0], deskRole: "supervisor", rights: ["teamReports"] },
          {
            userId: session.user.id,
            providerAdminId: null,
            useSharedSender: true,
            queueIds: ["team:1"],
            grants: ["read", "triage", "tickets", "edit"],
            deskRole: "operator",
            rights: [],
          },
        ],
      },
    };
    const next = await post("/preview", setup);
    expect(next.status).toBe(200);
    expect((await post("/apply", { token: ((await next.json()) as { token: string }).token })).status).toBe(200);
    expect((await other(path + key + "/queue", { method: "POST", json: {} })).status).toBe(200);
    expect((await other(path + key + "/workload")).status).toBe(404);
    expect((await b(path + key + "/workload")).status).toBe(200);
    expect((await b(path + key + "/service")).status).toBe(200);
    const self = await other(path + key + "/reports?days=7");
    expect(self.status).toBe(200);
    expect(await self.json()).not.toHaveProperty("totals");
    expect(await (await b(path + key + "/reports?days=30")).json()).toHaveProperty("totals");
    expect((await other(path + key + "/availability", { method: "POST", json: { mode: "available" } })).status).toBe(
      404,
    );
    expect(
      (
        await other(path + key + "/owner?externalId=44&version=1", {
          method: "POST",
          json: { userId: session.user.id },
        })
      ).status,
    ).toBe(404);
    const before = requests.length;
    for (const action of [
      { kind: "tag", id: "blue" },
      { kind: "attributes", title: "Test", fields: {} },
    ]) {
      const req = { externalId: "44", version: 1, id: randomUUID(), action };
      expect((await other(path + key + "/review", { method: "POST", json: req })).status).toBe(403);
    }
    expect(requests).toHaveLength(before);
  } finally {
    await s.close();
  }
}, 60000);
