import { afterEach, beforeEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  type Browser,
  browser,
  createTestServer,
  joinByInvitation,
  ORIGIN,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const zeros = (n: number) => new Array<number>(n).fill(0);
const box = (type: string, ...parts: number[][]) => {
  const body = parts.flat();
  return [...u32(body.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...body];
};
/** The least of an MP4 that says it is a 1280×720 H.264 video. */
const VIDEO = new Uint8Array([
  ...box("ftyp", zeros(8)),
  ...box("mdat", zeros(4000)),
  ...box(
    "moov",
    box(
      "trak",
      box("tkhd", zeros(40), u32(1 << 16), zeros(12), u32(1 << 16), zeros(16), u32(1280 << 16), u32(720 << 16)),
      box(
        "mdia",
        box("hdlr", zeros(8), [118, 105, 100, 101], zeros(12)),
        box(
          "minf",
          box("stbl", box("stsd", zeros(4), u32(1), box("avc1", zeros(78), box("avcC", [1, 0x64, 0, 0x1f])))),
        ),
      ),
    ),
  ),
]);

const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const still = async (width = 640, height = 360) =>
  Buffer.from(
    await new Bun.Image(Buffer.from(DOT, "base64"))
      .resize(width, height, { fit: "fill" })
      .webp({ quality: 80 })
      .bytes(),
  ).toString("base64");

interface File_ {
  id: string;
  content: { video?: Record<string, unknown>; wave?: unknown };
}
async function upload(
  b: Browser,
  orgId: string,
  channelId?: string,
  stills?: string,
  file = new File([VIDEO], "demo.mp4", { type: "video/mp4" }),
) {
  const form = new FormData();
  form.set("file", file);
  if (channelId) form.set("channelId", channelId);
  if (stills !== undefined) form.set("stills", stills);
  const res = await t.app.request(`/api/app/organizations/${orgId}/artifacts/files`, {
    method: "POST",
    headers: { cookie: b.cookie(), origin: ORIGIN },
    body: form,
  });
  expect(res.status).toBe(201);
  return (await res.json()) as File_;
}
const at = (orgId: string, id: string) => `/api/app/organizations/${orgId}/artifacts/${id}`;
const give = (b: Browser, orgId: string, id: string, stills: object, version = 1) =>
  b(`${at(orgId, id)}/stills?version=${version}`, { method: "PUT", json: stills });
const see = (b: Browser, orgId: string, id: string, of = "start") => b(`${at(orgId, id)}/still?version=1&of=${of}`);

async function workspace() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "ana@example.com");
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  await seedOrg(stranger);
  return { owner, member, stranger, orgId, channelId };
}
const blobs = async () => (await t.adapters.platformBlobs.list("orgs/")).filter((key) => key.endsWith(".webp"));

test("a video uploaded with its stills says so at once: its length, its codec, and pictures the browser keeps", async () => {
  const { owner, member, stranger, orgId, channelId } = await workspace();
  const sent = JSON.stringify({ start: await still(), cover: await still(), durationMs: 6400 });
  const video = await upload(owner, orgId, channelId, sent);
  const facts = { durationMs: 6400, start: true, cover: true, codec: "avc1.64001f" };
  expect(video.content.video).toEqual(facts);
  // Never as a sound's wave, which the apps that know no stills would draw.
  expect(video.content.wave).toBeUndefined();

  for (const of of ["start", "cover"]) {
    const picture = await see(member, orgId, video.id, of);
    expect(picture.status).toBe(200);
    expect(picture.headers.get("content-type")).toBe("image/webp");
    expect(picture.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(picture.headers.get("x-content-type-options")).toBe("nosniff");
  }
  expect((await see(stranger, orgId, video.id)).status).toBe(403);
  expect((await see(browser(t), orgId, video.id)).status).toBe(401);
  expect((await see(owner, orgId, video.id, "middle")).status).toBe(400);

  // The Drive's list says it too, so its card asks for nothing else.
  const list = (await (await owner(`/api/app/organizations/${orgId}/artifacts`)).json()) as {
    artifacts: { id: string; file?: { video?: unknown } }[];
  };
  expect(list.artifacts.find((a) => a.id === video.id)?.file?.video).toEqual(facts);
});

test("an upload is kept whatever came as its stills, and an older video takes them from who sees it, once each", async () => {
  const { owner, member, stranger, orgId, channelId } = await workspace();
  for (const bad of ["{", "{}", JSON.stringify({ start: await still(300, 300), durationMs: 10 })])
    expect((await upload(owner, orgId, channelId, bad)).content.video).toBeUndefined();
  expect(await blobs()).toEqual([]);

  const video = await upload(owner, orgId, channelId);
  expect((await see(member, orgId, video.id)).status).toBe(404);
  expect((await give(stranger, orgId, video.id, { start: await still(), durationMs: 10 })).status).toBe(403);
  const refused = await give(member, orgId, video.id, { start: await still(300, 300), durationMs: 10 });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: { code: "artifact.still_invalid" } });
  expect((await give(member, orgId, video.id, { durationMs: 10 })).status).toBe(400);
  expect((await give(member, orgId, video.id, { start: await still(), durationMs: 10 }, 7)).status).toBe(404);
  expect(await blobs()).toEqual([]);

  // Its first viewer in the channel, then its first one in the Drive.
  const first = await give(member, orgId, video.id, { start: await still(), durationMs: 6400 });
  expect(await first.json()).toEqual({ durationMs: 6400, start: true, codec: "avc1.64001f" });
  const drawn = await (await see(member, orgId, video.id)).arrayBuffer();
  const second = await give(owner, orgId, video.id, {
    start: await still(320, 180),
    cover: await still(),
    durationMs: 9,
  });
  expect(await second.json()).toEqual({ durationMs: 6400, start: true, cover: true, codec: "avc1.64001f" });
  // The one there stays, whoever sends another.
  expect(new Uint8Array(await (await see(owner, orgId, video.id)).arrayBuffer())).toEqual(new Uint8Array(drawn));
  expect((await give(owner, orgId, video.id, { start: await still(320, 180), durationMs: 9 })).status).toBe(200);
  expect(new Uint8Array(await (await see(owner, orgId, video.id)).arrayBuffer())).toEqual(new Uint8Array(drawn));

  // Only a video has them.
  const notes = await upload(
    owner,
    orgId,
    channelId,
    undefined,
    new File(["words"], "notes.txt", { type: "text/plain" }),
  );
  expect((await give(owner, orgId, notes.id, { start: await still(), durationMs: 10 })).status).toBe(400);
});

test("a still is as private as its video: a file kept to its maker, one deleted, a member who left", async () => {
  const { owner, member, orgId, channelId } = await workspace();
  const sent = JSON.stringify({ start: await still(), durationMs: 6400 });
  const own = await upload(owner, orgId, undefined, sent);
  await owner(`${at(orgId, own.id)}/sharing`, {
    method: "PUT",
    json: { mode: "conversation", userIds: [], roleIds: [] },
  });
  expect((await see(owner, orgId, own.id)).status).toBe(200);
  expect((await see(member, orgId, own.id)).status).toBe(404);
  expect((await give(member, orgId, own.id, { cover: await still(), durationMs: 10 })).status).toBe(404);

  const shared = await upload(owner, orgId, channelId, sent);
  expect((await see(member, orgId, shared.id)).status).toBe(200);
  await owner(at(orgId, shared.id), { method: "DELETE" });
  expect((await see(member, orgId, shared.id)).status).toBe(404);
  expect((await see(owner, orgId, shared.id)).status).toBe(404);
  // Deleted for good, the picture goes with the video.
  expect(await blobs()).toHaveLength(2);
  expect(
    (await owner(`/api/app/organizations/${orgId}/artifacts-trash/${shared.id}`, { method: "DELETE" })).status,
  ).toBeLessThan(300);
  expect(await blobs()).toHaveLength(1);
  const rows = await t.db
    .select({ key: schema.artifactVersions.blobKey })
    .from(schema.artifactVersions)
    .where(and(eq(schema.artifactVersions.artifactId, own.id), eq(schema.artifactVersions.version, 1)));
  expect(await blobs()).toEqual([`${rows[0]?.key}.start.webp`]);

  const kept = await upload(owner, orgId, channelId, sent);
  const { user } = (await (await member("/api/app/me")).json()) as { user: { id: string } };
  expect((await see(member, orgId, kept.id)).status).toBe(200);
  await owner(`/api/app/organizations/${orgId}/members/${user.id}`, { method: "DELETE" });
  expect((await see(member, orgId, kept.id)).status).toBe(403);
});
