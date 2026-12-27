import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { createLocalJWKSet, jwtVerify } from "jose";
import { ConflictError, ForbiddenError, ValidationError } from "../src/errors";
import * as app from "../src/studio";
import { starter } from "../src/studio/starters";
import { projectFixture } from "./studio-fixture";

const origin = "https://workspace.example.org";
const env = { publicUrl: origin };
test("private objects use fresh scoped assertions, limit sizes and check duplicate and retrieved bytes", async () => {
  const signed = { publicUrl: origin, signingKeys: JSON.stringify(await app.rotateIssuer()) };
  const s = { orgId: randomUUID(), appId: randomUUID() };
  const subject = randomUUID(),
    releaseId = randomUUID(),
    projectId = "d".repeat(20);
  const target = { subject, releaseId, projectId };
  const issuer = app.appIssuer(signed, s);
  const publishable = "sb_publishable_" + randomUUID().replaceAll("-", "");
  const accessToken = randomUUID();
  const data = Buffer.from("example\\x00tail");
  const content = data.toString("base64"),
    digest = createHash("sha256").update(data).digest("hex");
  const tokens = new Set<string>();
  let stored: Buffer | undefined;
  let denied = false;
  const request = async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    if (url.startsWith("https://api.supabase.com/")) {
      expect(headers.get("authorization")).toBe("Bearer " + accessToken);
      return Response.json([{ type: "publishable", name: "default", api_key: publishable }]);
    }
    expect(headers.get("apikey")).toBe(publishable);
    expect(headers.get("authorization")).not.toContain(accessToken);
    const token = String(headers.get("authorization")).slice(7);
    expect(tokens.has(token)).toBeFalse();
    tokens.add(token);
    expect(init.redirect).toBe("error");
    const { payload } = await jwtVerify(token, createLocalJWKSet(app.publicSigningKeys(signed)), {
      issuer,
      audience: issuer,
    });
    expect(payload).toMatchObject({
      release_id: releaseId,
      sub: subject,
      environment: "production",
      app_id: s.appId,
      org_id: s.orgId,
      capability: "storage",
      file_digest: digest,
    });
    expect(payload.operation).toBeUndefined();
    expect(url).toBe(
      "https://" + projectId + ".supabase.co/storage/v1/object/workspace-private/" + subject + "/" + digest,
    );
    if (denied) return new Response(null, { status: 403 });
    if (init.method === "POST") {
      expect(payload.file_action).toBe("put");
      if (stored) return new Response(null, { status: 409 });
      stored = Buffer.from(await new Response(init.body).arrayBuffer());
      return Response.json({ Key: "ok" });
    }
    if (init.method === "DELETE") {
      expect(payload.file_action).toBe("remove");
      stored = undefined;
      return Response.json([]);
    }
    expect(payload.file_action).toBe("get");
    return new Response(stored ?? null, { status: stored ? 200 : 404 });
  };
  const provider = app.supabaseProvider(
    { organization: "company", regions: ["us-east-1"], accessToken },
    signed,
    request as unknown as typeof fetch,
  );
  const file = provider.file;
  if (!file) throw Error("No file adapter");
  const put = () => file(s, target, { action: "put", content }),
    read = () => file(s, target, { action: "get", digest });
  expect(await put()).toEqual({ digest, size: data.length });
  expect(await put()).toEqual({ digest, size: data.length });
  expect(await read()).toMatchObject({ content });
  stored = Buffer.from("inconsistent");
  await expect(put()).rejects.toBeInstanceOf(ConflictError);
  await expect(read()).rejects.toBeInstanceOf(ConflictError);
  denied = true;
  await expect(read()).rejects.toBeInstanceOf(ForbiddenError);
  denied = false;
  expect(await file(s, target, { action: "remove", digest })).toMatchObject({ removed: true });
  await expect(read()).rejects.toBeInstanceOf(ConflictError);
  await expect(file(s, target, { action: "put", content: "----" })).rejects.toBeInstanceOf(ValidationError);
  await expect(file(s, target, { action: "put", content: Buffer.alloc(262145).toString("base64") })).rejects.toThrow();
  await expect(file(s, target, { action: "get", digest: "../" + digest })).rejects.toThrow();
});
test("a watched result uses the current release, read permissions and membership on each delivery", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, admin, viewer, orgId, appId } = f;
    const raw = JSON.parse(String(starter("Example", "Example", "leave")["app.yaml"]));
    raw.permissions.push("realtime");
    const v = await f.accept(await f.edit(await f.open(), "app.yaml", JSON.stringify(raw)));
    const releaseId = await f.publish(v);
    const { code } = await app.launch(db, viewer, env, { appId, releaseId, embedded: true, origin });
    const { token } = await app.exchangeLaunch(
      db,
      env,
      origin,
      { orgId, appId, environment: "production", code },
      viewer,
    );
    const actor = await app.runtimeActor(db, env, { orgId, appId }, token, origin, viewer);
    const watch = (operation = "list_requests", cursor?: string) =>
      app.resourceAction(db, actor, appId, { kind: "watch", read: { operation, args: {} }, cursor }, app.noProviders);
    const initial = await watch();
    if (!("cursor" in initial)) throw Error("Missing cursor");
    expect(initial).toMatchObject({ changed: true, value: { result: { items: [] } } });
    const repeated = await watch("list_requests", String(initial.cursor));
    expect(repeated).toMatchObject({ changed: false });
    expect(repeated).not.toHaveProperty("value");
    await expect(watch("request_leave")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(watch("team_requests")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      app.resourceAction(
        db,
        actor,
        appId,
        { kind: "file", file: { action: "get", digest: "d".repeat(64) } },
        app.noProviders,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      app.resourceAction(
        db,
        admin,
        appId,
        { kind: "watch", read: { operation: "list_requests", args: {} } },
        app.noProviders,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await db
      .update(schema.studioCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(schema.studioCredentials.appId, appId));
    await expect(watch()).rejects.toBeInstanceOf(ForbiddenError);
  } finally {
    await f.close();
  }
});
