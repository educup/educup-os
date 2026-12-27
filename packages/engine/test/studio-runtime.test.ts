import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { ConflictError, ForbiddenError, NotFoundError } from "../src/errors";
import * as app from "../src/studio";
import { projectFixture } from "./studio-fixture";

const origin = "https://workspace.example.com";
const settings = { publicUrl: origin, serviceOrigin: "https://apps.example.net" };
test("a launch code binds one release, person, origin and app. Only the host exchanges embedded codes.", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, appId, orgId, open, accept, publish, editor, viewer, admin } = f;
    const draft = await open();
    const preview = await app.previewDraft(db, editor, draft.ref);
    expect(preview.environment).toBe("preview");
    expect(preview.bundle.files["index.html"]).toContain("html");
    await expect(app.previewDraft(db, viewer, draft.ref)).rejects.toBeInstanceOf(NotFoundError);
    const releaseId = await publish(await accept(draft));
    const scope = { appId, orgId };
    const options = { appId, releaseId, embedded: true, origin };
    const ticket = await app.launch(db, admin, settings, options);
    const input = { ...scope, code: ticket.code, environment: "production" as const };
    expect(JSON.stringify(await db.select().from(schema.studioCredentials))).not.toContain(input.code);
    const use = () => app.exchangeLaunch(db, settings, origin, input, admin);
    for (const mismatch of [{ orgId: randomUUID() }, { appId: randomUUID() }]) {
      await expect(app.exchangeLaunch(db, settings, origin, { ...input, ...mismatch }, admin)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
    await expect(app.exchangeLaunch(db, settings, origin, input)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(app.exchangeLaunch(db, settings, origin, input, viewer)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(app.exchangeLaunch(db, settings, settings.serviceOrigin, input, admin)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const results = await Promise.allSettled([use(), use()]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    const session = ok[0]?.value;
    if (!session) throw Error("Missing handle");
    const actor = await app.runtimeActor(db, settings, scope, session.token, origin, admin);
    await expect(app.runtimeActor(db, settings, scope, session.token, origin)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(app.runtimeActor(db, settings, scope, session.token, origin, editor)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const info = await app.describeRuntime(db, actor, appId, true);
    expect(info.identity?.subject).toMatch(/^[a-f0-9-]{36}$/);
    expect(info.bundle?.files["index.html"]).toContain("html");
    expect(info.bundle?.files["AGENTS.md"]).toBeUndefined();
    expect(await app.runOperation(db, actor, appId, { operation: "list_requests", args: {} })).toMatchObject({
      status: "done",
      result: { items: [] },
    });
    const change = await app.runOperation(db, actor, appId, {
      operation: "request_leave",
      args: { title: "One", days: 1 },
      requestKey: randomUUID(),
    });
    expect(change.status).toBe("approval");
    const [pending] = await app.operationReceipts(db, admin, appId);
    if (!pending) throw Error("No pending approval");
    await expect(
      app.decideOperation(db, actor, appId, pending.receiptId, pending.approval, true),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await app.decideOperation(db, admin, appId, pending.receiptId, pending.approval, true);
    expect((await app.runOperation(db, actor, appId, { operation: "list_requests", args: {} })).result).toMatchObject({
      items: [{ fields: { title: "One", days: 1 } }],
    });
    await publish(await accept(await f.edit(await open(), "web/logo.txt", "test")), releaseId);
    await expect(app.describeRuntime(db, actor, appId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(app.launch(db, admin, settings, options)).rejects.toBeInstanceOf(ConflictError);
    expect(JSON.stringify(await db.select().from(schema.auditLog))).not.toContain(input.code);
  } finally {
    await f.close();
  }
});
test("external app origin and domain status are checked at every session lookup, role loss wins immediately", async () => {
  const f = await projectFixture();
  try {
    const { db, viewer, admin, appId, orgId, accept, open, publish } = f;
    const releaseId = await publish(await accept(await open()));
    const scope = { appId, orgId };
    const standalone = (host: string) =>
      app.launch(db, viewer, settings, { appId, releaseId, embedded: false, origin: host });
    for (const host of [
      origin,
      "https://example.org",
      "https://other.apps.example.net",
      "https://apps.example.net",
      "null",
      "https://workspace.example.com",
      "https://" + appId + ".apps.example.net/extra",
    ]) {
      await expect(standalone(host)).rejects.toBeInstanceOf(ForbiddenError);
    }
    const hostname = "work.example.net",
      url = "https://" + hostname;
    await db
      .insert(schema.studioDomains)
      .values({ ...scope, hostname, ownerId: admin.userId, status: "active", challenge: "abc", target: "app.test" });
    const begin = async (host: string) => {
      const { code } = await standalone(host);
      const { token } = await app.exchangeLaunch(db, settings, host, { ...scope, code, environment: "production" });
      return () => app.runtimeActor(db, settings, scope, token, host);
    };
    const external = await begin(url);
    expect((await external()).userId).toBe(viewer.userId);
    await db.update(schema.studioDomains).set({ status: "pending" }).where(eq(schema.studioDomains.hostname, hostname));
    await expect(external()).rejects.toBeInstanceOf(ForbiddenError);
    const consume = await begin("https://" + appId + ".apps.example.net");
    const actor = await consume();
    expect((await app.describeRuntime(db, actor, appId)).identity).toBeNull();
    await expect(app.runOperation(db, actor, appId, { operation: "anything", args: {} })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await app.updateSettings(db, admin, { ...f.settings, expected: 2, grants: [] });
    await expect(consume()).rejects.toThrow();
    await expect(app.describeRuntime(db, actor, appId)).rejects.toThrow();
  } finally {
    await f.close();
  }
});
test("an isolated managed app has a stable subject, short assertion, rotating public keys and a specific issuer", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, admin, appId, orgId, accept, open, publish } = f;
    const releaseId = await publish(await accept(await open()));
    const s = { orgId, appId };
    const { code } = await app.launch(db, admin, settings, { appId, releaseId, embedded: true, origin });
    const { token } = await app.exchangeLaunch(db, settings, origin, { ...s, code, environment: "production" }, admin);
    const caller = await app.runtimeActor(db, settings, s, token, origin, admin);
    const keys = JSON.stringify(await app.rotateIssuer());
    const env = { ...settings, signingKeys: keys };
    await expect(app.providerAssertion(db, caller, appId, env)).rejects.toBeInstanceOf(ForbiddenError);
    await db.update(app.apps).set({ backend: "managed" }).where(app.scoped(app.apps, s));
    const old = await app.providerAssertion(db, caller, appId, env);
    const next = { ...env, signingKeys: JSON.stringify(await app.rotateIssuer(keys)) };
    const fresh = await app.providerAssertion(db, caller, appId, next);
    const discovery = app.discoveryDocument(next, s);
    const pub = app.publicSigningKeys(next);
    expect(pub.keys.every((k) => !("d" in k))).toBe(true);
    expect(decodeProtectedHeader(old).kid).not.toBe(decodeProtectedHeader(fresh).kid);
    const jwks = createLocalJWKSet(pub);
    const verify = (value: string, audience = discovery.issuer) =>
      jwtVerify(value, jwks, { issuer: discovery.issuer, algorithms: ["ES256"], audience });
    for (const signed of [old, fresh]) {
      const { payload } = await verify(signed);
      expect(payload).toMatchObject({
        sub: app.subjectId(s, admin.userId),
        role: "authenticated",
        environment: "production",
        org_id: orgId,
        app_id: appId,
        release_id: releaseId,
      });
      expect(Number(payload.exp) - Number(payload.iat)).toBe(60);
      expect(payload.email).toBeUndefined();
      await expect(verify(signed, discovery.issuer + "/preview")).rejects.toThrow();
    }
    expect(app.subjectId({ ...s, appId: randomUUID() }, admin.userId)).not.toBe(app.subjectId(s, admin.userId));
    await app.closeRuntime(db, caller, appId);
    await expect(app.providerAssertion(db, caller, appId, env)).rejects.toBeInstanceOf(ForbiddenError);
  } finally {
    await f.close();
  }
});
