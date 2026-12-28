import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { savePolicy, updateSettings } from "../src/studio/catalog";
import { zeroRates } from "../src/studio/providers";
import { workOnce } from "../src/studio/queue";
import { listWork, requestWork } from "../src/studio/requests";
import { openPreview, previewSession, sandboxProvider } from "../src/studio/sandbox";
import { starter } from "../src/studio/starters";
import { authorizeSpend, usage } from "../src/studio/usage";
import { projectFixture } from "./studio-fixture";

const config = {
  token: "q".repeat(44),
  controlOrigin: "https://container.acme.test",
  previewOrigin: "https://preview.project.invalid",
};
const publicUrl = "https://chat.acme.test";
function fixture() {
  const expiresAt = new Date(Date.now() + 900000).toISOString();
  const generation = randomUUID(),
    bodies: string[] = [];
  const network = (async (url: string, init: RequestInit) => {
    expect(new URL(url).origin).toBe(config.controlOrigin);
    expect(init.redirect).toBe("error");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + config.token);
    const text = String(init.body);
    const { kind, revision } = JSON.parse(text);
    expect(text).not.toContain(config.token);
    bodies.push(text);
    if (kind === "open") return Response.json({ output: "", code: 0, generation, expiresAt });
    if (kind === "build")
      return Response.json({ output: "", code: 0, files: { "index.html": "<!doctype html><p>" + revision } });
    return Response.json({ code: 0, output: "" });
  }) as unknown as typeof fetch;
  const sandbox = sandboxProvider(config, publicUrl, network);
  return { bodies, sandbox, profiles: { sandbox, rates: zeroRates, publicUrl } };
}

test("live preview is draft-scoped, single-use, rechecks access, pins the generation through HMR and expires on suspension", async () => {
  const f = await projectFixture();
  try {
    const { db, appId, orgId, editor, second, admin, viewer } = f;
    const { profiles, bodies } = fixture();
    const draft = await f.open(),
      other = await f.open(second);
    const session = (origin: string, key: string) =>
      previewSession(db, origin, key, (org) => (org === orgId ? config : undefined));
    async function run(d: typeof draft, kind: "open" | "suspend" = "open") {
      const p = { ...d.ref, kind, key: randomUUID() };
      const queued = await requestWork(db, d.actor, profiles, p);
      expect((await requestWork(db, d.actor, profiles, p)).jobId).toEqual(queued.jobId);
      expect(await workOnce(db, profiles, { orgId, appId })).toMatchObject({ state: "ready" });
    }
    await expect(openPreview(db, editor, config, draft.ref)).rejects.toThrow();
    await run(draft);
    await run(other);
    expect(bodies).toHaveLength(2);
    expect(bodies.join("")).not.toContain(editor.userId);
    await expect(openPreview(db, second, config, draft.ref)).rejects.toThrow();
    await expect(openPreview(db, viewer, config, draft.ref)).rejects.toThrow();
    const url = new URL((await openPreview(db, editor, config, draft.ref)).url);
    const url2 = new URL((await openPreview(db, second, config, other.ref)).url);
    expect(url.origin).not.toBe(url2.origin);
    expect(url.hostname.endsWith(".preview.project.invalid")).toBeTrue();
    const key = url.hash.slice(1);
    await expect(session(url2.origin, key)).rejects.toThrow();
    const pair = await Promise.allSettled([session(url.origin, key), session(url.origin, key)]);
    expect(pair.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const result = pair.find((r) => r.status === "fulfilled")?.value;
    if (!result || !("accessToken" in result) || typeof result.accessToken !== "string")
      throw Error("session expected");
    const access = result.accessToken;
    await expect(session(url.origin, key)).rejects.toThrow();
    expect(await session(url.origin, access)).toMatchObject({ changed: false, revision: draft.ref.expected });
    await expect(session(url2.origin, access)).rejects.toThrow();
    const newer = await f.edit(draft, "web/styles.css", "body{color:teal}");
    expect(await session(url.origin, access)).toMatchObject({ changed: true });
    await expect(openPreview(db, editor, config, newer.ref)).rejects.toThrow();
    expect(await workOnce(db, profiles, { orgId, appId })).toMatchObject({ state: "ready" });
    expect(await session(url.origin, access)).toMatchObject({ changed: false, revision: newer.ref.expected });
    await run(newer, "suspend");
    await expect(session(url.origin, access)).rejects.toThrow();
    const next = await session(url2.origin, url2.hash.slice(1));
    if (!("accessToken" in next) || typeof next.accessToken !== "string") throw Error("session expected");
    await updateSettings(db, admin, { ...f.settings, expected: 2, grants: [] });
    await expect(session(url2.origin, next.accessToken)).rejects.toThrow();
  } finally {
    await f.close();
  }
});
test("a paid preview refreshes only the original authorized generation and deadline", async () => {
  const f = await projectFixture();
  try {
    const { admin, editor, orgId, db, appId } = f;
    const { profiles, bodies } = fixture();
    const paid = { ...profiles, rates: { ...zeroRates, sandbox: 5 } };
    await savePolicy(db, admin, {
      expected: 0,
      appLimit: 10,
      review: true,
      membersCreate: false,
      automatic: false,
      budgetCents: 5,
      region: "auto",
      installationId: null,
      repositoryOwner: null,
    });
    await updateSettings(db, admin, { ...f.settings, expected: 2, budgetCents: 5 });
    const d = await f.open();
    const open = { ...d.ref, kind: "open" as const, key: randomUUID() };
    await expect(requestWork(db, editor, paid, { ...open, warm: randomUUID() })).rejects.toThrow("Preview changed");
    const job = await requestWork(db, editor, paid, open);
    expect(job).toMatchObject({ state: "approval", estimatedCents: 5 });
    expect(await workOnce(db, paid, { appId, orgId })).toBeUndefined();
    const work = await listWork(db, admin, { appId, offset: 0 });
    const grant = { appId, jobId: job.jobId, approval: work.items[0]?.estimate ?? "", approve: true };
    await authorizeSpend(db, admin, grant);
    expect(await workOnce(db, paid, { appId, orgId })).toMatchObject({ state: "ready", spentCents: 5 });
    const edit = await f.edit(d, "web/styles.css", "body{color:teal}");
    expect(await workOnce(db, paid, { appId, orgId })).toMatchObject({ state: "ready", spentCents: 0 });
    expect(JSON.parse(bodies[1] ?? "{}").warmGeneration).toBeTruthy();
    expect(await usage(db, admin, appId)).toMatchObject({ workspace: 5, workspaceAlert: "limit" });
    const unsafe = {
      ...paid,
      sandbox: {
        ...paid.sandbox,
        async run(...args: Parameters<typeof paid.sandbox.run>) {
          const r = await paid.sandbox.run(...args);
          return { ...r, expiresAt: new Date(Date.now() + 1800000).toISOString() };
        },
      },
    };
    await f.edit(edit, "web/styles.css", "body{color:blue}");
    expect(await workOnce(db, unsafe, { appId, orgId })).toMatchObject({ state: "failed", code: "preview_restart" });
    expect((await usage(db, admin, appId)).workspace).toBe(5);
  } finally {
    await f.close();
  }
});
test("the builder never receives workspace credentials and refuses co-located preview hosts or unverified results", async () => {
  expect(() => sandboxProvider({ ...config, previewOrigin: "https://other.acme.test" }, publicUrl)).toThrow(
    "sandbox_origin",
  );
  const input = {
    orgId: "test",
    appId: randomUUID(),
    draftId: randomUUID(),
    key: randomUUID(),
    files: starter("Test", "Sample", "website"),
    revision: "b".repeat(64),
    timeoutSeconds: 10,
  };
  let calls = 0;
  const guard = async () => {
    calls++;
  };
  const { sandbox, bodies } = fixture();
  const r = await sandbox.build(input, guard);
  expect(r.output["index.html"]).toContain(input.revision);
  expect(calls).toBe(2);
  for (const id of [input.orgId + "-private", input.appId, input.draftId]) expect(bodies[0]).not.toContain(id);
  const refuse = sandboxProvider(config, publicUrl, (async () =>
    Response.json({ code: 1, step: "lint", output: "raw provider log" })) as unknown as typeof fetch);
  await expect(refuse.build(input, guard)).rejects.toThrow("sandbox_lint");
  await expect(
    sandbox.build(input, async () => {
      throw Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  expect(bodies).toHaveLength(1);
});
