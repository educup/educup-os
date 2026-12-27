import { expect, test } from "bun:test";
import { createHmac, randomUUID } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { ForbiddenError } from "../src/errors";
import * as studio from "../src/studio";
import { starter } from "../src/studio/starters";
import { projectFixture } from "./studio-fixture";

const resolve = async () => ["93.184.216.34"];
const url = "https://callback.example.org/actions?private=sample";
const events: ("release.activated" | "operation.committed" | "schedule.elapsed")[] = [
  "release.activated",
  "operation.committed",
  "schedule.elapsed",
];
const inMinutes = (t: Date, n: number) => new Date(+t + n * 60000);
test("events are signed over original bytes. A failed request keeps one id, and secrets, paths and business data never appear in history", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, appId, admin, editor, keyWrapper } = f;
    const profiles = { ...studio.noProviders, publicUrl: "https://chat.example.org", keyWrappers: [keyWrapper] };
    const create = { appId, target: { url, events }, expected: null };
    await expect(studio.configureHook(db, editor, profiles, create, resolve)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(studio.configureHook(db, admin, profiles, create, async () => ["127.0.0.1"])).rejects.toThrow();
    const { hook, secret } = await studio.configureHook(db, admin, profiles, create, resolve);
    if (!secret || !hook) throw Error("Missing callback proof");
    expect(hook.origin).toBe("https://callback.example.org");
    const stored = JSON.stringify(await db.select().from(schema.studioHooks));
    expect(stored).not.toContain("private=");
    expect(stored).not.toContain(secret);
    await expect(studio.configureHook(db, admin, profiles, create, resolve)).rejects.toThrow();
    const version = await f.accept(await f.open());
    const releaseId = await f.publish(version);
    const sent: { id: string; body: string; time: string }[] = [];
    const send = (async (dest: string, req: RequestInit) => {
      expect(dest).toBe(url);
      expect(req.redirect).toBe("error");
      const h = new Headers(req.headers);
      const id = h.get("webhook-id") ?? "";
      const time = h.get("webhook-timestamp") ?? "";
      const body = String(req.body);
      const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
        .update([id, time, body].join("."))
        .digest("base64");
      expect(h.get("webhook-signature")).toBe("v1," + mac);
      expect(JSON.parse(body)).toMatchObject({ appId, releaseId, id });
      sent.push({ id, time, body });
      return new Response(null, { status: sent.length === 1 ? 503 : 204 });
    }) as unknown as typeof fetch;
    const start = new Date(Date.now() + 1000);
    const step = (time = start) => studio.deliverStudioEvent(db, () => profiles, time, send);
    expect(await Promise.all([step(), step()]).then((r) => r.filter(Boolean).length)).toBe(1);
    expect(await step()).toBeFalse();
    expect(await step(inMinutes(start, 1))).toBeTrue();
    expect(sent).toHaveLength(2);
    expect(sent[0]?.id).toBe(sent[1]?.id ?? "");
    expect(sent[0]?.body).toBe(sent[1]?.body ?? "");
    expect(sent[1]?.time).not.toBe(sent[0]?.time ?? "");
    await studio.invokeOperation(
      db,
      admin,
      appId,
      "request_leave",
      { title: "Confidential employee request", days: 1 },
      randomUUID(),
    );
    const [request] = await studio.operationReceipts(db, admin, appId);
    if (!request) throw Error("Missing receipt");
    for (let i = 0; i < 2; i++)
      await studio.decideOperation(db, admin, appId, request.receiptId, request.approval, true);
    expect(await step(inMinutes(start, 2))).toBeTrue();
    expect(await step(inMinutes(start, 3))).toBeFalse();
    expect(sent).toHaveLength(3);
    expect(sent[2]?.body).toContain("operation.committed");
    expect(sent[2]?.body).not.toContain("Confidential employee request");
    const history = await studio.hookSettings(db, admin, { appId, offset: 0 });
    expect(history.items.map((item) => item.state)).toEqual(["sent", "sent"]);
    expect(history.items.map((item) => item.attempts).sort()).toEqual([1, 2]);
    expect(JSON.stringify(history)).not.toContain(secret);
    expect(JSON.stringify(history)).not.toContain("private=");
    await expect(studio.hookSettings(db, editor, { appId, offset: 0 })).rejects.toBeInstanceOf(ForbiddenError);
  } finally {
    await f.close();
  }
});
test("schedules collapse a missed interval, reject stale releases and stop old deliveries on rotation and removal", async () => {
  const f = await projectFixture();
  try {
    const { db, appId, admin } = f;
    const profiles = { ...studio.noProviders, publicUrl: "https://chat.example.org", keyWrappers: [f.keyWrapper] };
    const configuration = { appId, target: { url, events: ["schedule.elapsed" as const] }, expected: null };
    const { hook } = await studio.configureHook(db, admin, profiles, configuration, resolve);
    if (!hook) throw Error("Missing callback");
    const appYaml = JSON.parse(String(starter("Timer", "Timer", "website")["app.yaml"]));
    appYaml.schedules = [{ id: "summary", everyMinutes: 5 }];
    const first = await f.accept(await f.edit(await f.open(), "app.yaml", JSON.stringify(appYaml)));
    const installed = await f.publish(first);
    const now = new Date(Date.now() + 600000);
    expect(await studio.tickSchedule(db, now)).toBeTrue();
    expect(await studio.tickSchedule(db, now)).toBeFalse();
    expect(await studio.tickSchedule(db, inMinutes(now, 125))).toBeTrue();
    const history = () => studio.hookSettings(db, admin, { appId, offset: 0 });
    expect((await history()).items).toHaveLength(2);
    const second = await f.accept(await f.edit(await f.open(), "web/info.txt", "Different release"));
    const next = await f.publish(second, installed);
    const fired: string[] = [];
    const send = (async (_url: string, { body }: RequestInit) => {
      fired.push(String(body));
      return Response.json({});
    }) as unknown as typeof fetch;
    const later = inMinutes(now, 140);
    const step = () => studio.deliverStudioEvent(db, () => profiles, later, send);
    for (let i = 0; i < 2; i++) expect(await step()).toBeTrue();
    expect(fired).toHaveLength(0);
    expect(await studio.tickSchedule(db, inMinutes(now, 125))).toBeTrue();
    expect((await history()).items).toHaveLength(2);
    expect(await studio.tickSchedule(db, inMinutes(now, 130))).toBeTrue();
    expect(await step()).toBeTrue();
    expect(JSON.parse(fired[0] ?? "{}")).toMatchObject({
      releaseId: next,
      type: "schedule.elapsed",
      data: { schedule: "summary" },
    });
    expect(await studio.tickSchedule(db, later)).toBeTrue();
    const replacement = await studio.configureHook(
      db,
      admin,
      profiles,
      { ...configuration, expected: hook.id },
      resolve,
    );
    expect(await step()).toBeFalse();
    expect((await history()).items.filter((i) => i.state === "cancelled")).toHaveLength(3);
    await studio.configureHook(
      db,
      admin,
      profiles,
      { appId, expected: replacement.hook?.id ?? null, target: null },
      resolve,
    );
    expect(await studio.tickSchedule(db, inMinutes(now, 300))).toBeFalse();
    expect(fired).toHaveLength(1);
    const rows = await db.select().from(schema.studioDeliveries).where(eq(schema.studioDeliveries.appId, appId));
    expect(new Set(rows.map((r) => r.eventKey)).size).toBe(4);
  } finally {
    await f.close();
  }
});

test("changing the display name keeps registered events and archiving cancels them without forwarding", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, appId, admin, keyWrapper } = f;
    const profiles = { ...studio.noProviders, publicUrl: "https://chat.example.org", keyWrappers: [keyWrapper] };
    const { hook } = await studio.configureHook(
      db,
      admin,
      profiles,
      { appId, expected: null, target: { url, events } },
      resolve,
    );
    if (!hook) throw Error("No hook");
    await f.publish(await f.accept(await f.open()));
    const info = await studio.context(db, admin, appId);
    const updated = await studio.updateSettings(db, admin, {
      ...f.settings,
      expected: info.revision,
      name: "New title",
    });
    const registered = await studio.hookSettings(db, admin, { appId, offset: 0 });
    expect(registered.hook?.id).toBe(hook.id);
    expect(registered.items[0]?.state).toBe("queued");
    await studio.archiveProject(db, admin, appId, updated.revision);
    expect(await db.select().from(schema.studioHooks)).toHaveLength(0);
    expect((await db.select().from(schema.studioDeliveries)).map((row) => row.state)).toEqual(["cancelled"]);
  } finally {
    await f.close();
  }
});
