import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { deleteAccount, drainOutbox } from "../src";
import {
  bindings,
  createConfigurationSource,
  issueConfigurationToken,
  listConfigurationSources,
  managedConfigurationSource,
  objects,
  plans,
  publishedSource,
  resources,
  sources,
  updateConfigurationSource,
} from "../src/configuration/access";
import { type ConfigScope, configScopes, hashBytes, type SourceResource } from "../src/configuration/contract";
import { planConfiguration } from "../src/configuration/plan";
import {
  applyConfiguration,
  copyConfiguration,
  disconnectConfiguration,
  disconnectPreview,
  editConfigurationCopy,
  reviewConfiguration,
  rollbackConfiguration,
} from "../src/configuration/sync";
import { cleanConfigurationStaging, stageConfiguration } from "../src/configuration/uploads";
import { storedBytes } from "../src/storage";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});
async function fixture(joined = false) {
  f = await setup();
  const db = f.db;
  const who = { userId: joined ? (await addMember(db, f.org.id, "member", "Author")).id : f.owner.id, orgId: f.org.id };
  const deps = { db, blobs: f.artifactDeps.blobs };
  const { id } = await createConfigurationSource(deps, who, { name: "Notebook" });
  const rotate = async (scopes: ConfigScope[] = [...configScopes]) => {
    const issued = await issueConfigurationToken(deps, who, id, { scopes });
    return { token: issued.token ?? "" };
  };
  const auth = await rotate();
  const plan = (baseRevision: number, entries: SourceResource[], mode: "snapshot" | "delta" = "snapshot", as = auth) =>
    planConfiguration(deps, id, as, { schemaVersion: "1.0", revision: "test", baseRevision, mode, resources: entries });
  type Receipt = Awaited<ReturnType<typeof plan>>;
  const apply = (p: Receipt, key = "receipt-" + p.planId, as = auth) =>
    applyConfiguration(
      deps,
      id,
      as,
      { planId: p.planId, baseRevision: p.baseRevision, manifestDigest: p.manifestDigest },
      key,
    );
  const review = (p: Receipt) =>
    reviewConfiguration(deps, who, id, { planId: p.planId, manifestDigest: p.manifestDigest });
  const stage = (p: Receipt, content: Buffer, as = auth) =>
    stageConfiguration(deps, id, as, {
      planId: p.planId,
      digest: hashBytes(content),
      content: content.toString("base64"),
    });
  const list = () => db.select().from(resources).where(eq(resources.sourceId, id));
  return { db, deps, id, who, auth, plan, apply, review, stage, list, rotate };
}
const file = (path: string, content: string) => Buffer.from(JSON.stringify({ files: [{ path, content }] }));
const guide = file("INSTRUCTIONS.md", "Always cite reliable sources.");
const text: SourceResource = { id: "evidence", kind: "instructions", digest: hashBytes(guide) };
const skill = file("SKILL.md", "---\nname: report\ndescription: Write a short report.\n---\n\nSummarize the input.");
const template: SourceResource = { kind: "skill", id: "notes", digest: hashBytes(skill) };
const server: SourceResource = {
  id: "reference",
  kind: "mcp-server",
  transport: "stdio",
  command: "reference",
  args: ["serve"],
  platforms: ["linux"],
};
test("staging is inactive, atomic on apply and scoped, with stable IDs and no duplicate versions", async () => {
  const { db, id, plan, apply, stage, review, list, who, deps, auth } = await fixture();
  const initial = await plan(0, [text, template]);
  expect(initial.missingBlobs).toEqual([text.digest, template.digest]);
  expect(initial.creates).toHaveLength(2);
  await expect(apply(initial)).rejects.toMatchObject({ code: "incomplete" });
  await expect(stage(initial, Buffer.from("other"))).rejects.toMatchObject({ code: "conflict" });
  await stage(initial, guide);
  await stage(initial, guide);
  expect(await list()).toHaveLength(0);
  await expect(apply(initial)).rejects.toMatchObject({ code: "incomplete" });
  await expect(
    stageConfiguration(deps, id, auth, {
      planId: initial.planId,
      digest: template.digest,
      content: guide.toString("base64"),
    }),
  ).rejects.toMatchObject({ code: "digest_mismatch" });
  await stage(initial, skill);
  expect((await storedBytes(db, who.orgId)).platformBytes).toBe(skill.length + guide.length);
  expect((await storedBytes(db, who.orgId, null)).platformBytes).toBe(0);
  expect(await apply(initial)).toEqual({ revision: 1, status: "applied" });
  expect(await apply(initial)).toEqual({ revision: 1, status: "applied" });
  expect(await db.select().from(bindings)).toHaveLength(0);
  const old = await list();
  const repeat = await plan(1, [template, text]);
  expect(repeat.unchanged).toHaveLength(2);
  expect(repeat.missingBlobs).toEqual([]);
  expect(await apply(repeat)).toEqual({ revision: 1, status: "unchanged" });
  expect(await list()).toEqual(old);
  const rename = await plan(1, [{ ...template, name: "new-label" }], "delta");
  await expect(apply(rename)).rejects.toMatchObject({ code: "approval_required" });
  await review(rename);
  await apply(rename);
  const next = await list();
  expect(next.find((r) => r.name === "new-label")).toMatchObject({
    id: old.find((r) => r.kind === "skill")?.id,
    version: 2,
  });
  expect(next.find((r) => r.kind === "instructions")).toEqual(old.find((r) => r.kind === "instructions"));
  expect(await db.select().from(schema.configurationRevisions)).toHaveLength(2);
});
test("no token can change another owner's source, review, grant or affect a hidden kind", async () => {
  const { db, id, who, deps, auth, plan, stage, apply, list, rotate } = await fixture();
  const other = { ...who, userId: (await addMember(db, who.orgId, "admin", "Someone")).id };
  expect((await listConfigurationSources(deps, other)).sources).toEqual([]);
  await expect(managedConfigurationSource(db, other, id)).rejects.toMatchObject({ code: "not_found" });
  await expect(managedConfigurationSource(db, { ...who, orgId: crypto.randomUUID() }, id)).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(publishedSource(db, crypto.randomUUID(), auth, [])).rejects.toMatchObject({
    code: "invalid_credential",
  });
  await expect(
    createConfigurationSource(deps, other, { name: "other", ownerUserId: who.userId }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  const first = await plan(0, [text, template]);
  await stage(first, guide);
  await stage(first, skill);
  await apply(first);
  const limited = await rotate(["read", "plan", "sync", "skills:sync"]);
  await expect(plan(1, [text], "snapshot", limited)).rejects.toMatchObject({ code: "insufficient_scope" });
  await expect(plan(1, [])).rejects.toMatchObject({ code: "invalid_credential" });
  const empty = await plan(1, [], "snapshot", limited);
  expect(empty.retirements).toEqual([{ kind: "skill", id: "notes" }]);
  await expect(
    reviewConfiguration(deps, other, id, { planId: empty.planId, manifestDigest: empty.manifestDigest }),
  ).rejects.toMatchObject({ code: "not_found" });
  await expect(apply(empty, "hidden", limited)).rejects.toMatchObject({ code: "approval_required" });
  expect((await list()).filter((r) => !r.retiredAt)).toHaveLength(2);
  await updateConfigurationSource(deps, who, id, { enabled: false });
  await expect(publishedSource(db, id, limited, [])).rejects.toMatchObject({ code: "paused" });
  await updateConfigurationSource(deps, who, id, { enabled: true });
  await expect(apply(empty, "hidden", limited)).rejects.toMatchObject({ code: "not_found" });
  await issueConfigurationToken(deps, who, id, null);
  await expect(publishedSource(db, id, limited, [])).rejects.toMatchObject({ code: "invalid_credential" });
  expect(JSON.stringify(await listConfigurationSources(deps, who))).not.toContain(auth.token);
});
test("concurrent clients, expired reviews, local command changes and abandoned bytes", async () => {
  const { id, deps, who, plan, stage, apply, review, db, list } = await fixture();
  const pending = await plan(0, [server]);
  expect(pending.requiredApprovals[0]?.reason).toBe("connection");
  await expect(apply(pending)).rejects.toMatchObject({ code: "approval_required" });
  await review(pending);
  const rival = await plan(0, [server]);
  await review(rival);
  const results = await Promise.allSettled([apply(pending), apply(rival)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")?.reason).toMatchObject({ code: "stale_revision" });
  const abandoned = await plan(1, [text], "delta");
  await stage(abandoned, guide);
  await db
    .update(plans)
    .set({ expiresAt: new Date(0) })
    .where(eq(plans.id, abandoned.planId));
  await expect(apply(abandoned)).rejects.toMatchObject({ code: "expired" });
  expect(await cleanConfigurationStaging(deps, new Date(Date.now() + 3600_000))).toMatchObject({ objects: 1 });
  expect(await db.select().from(objects)).toHaveLength(0);
  expect(await list()).toHaveLength(1);
  const [current] = await list();
  if (!current) throw new Error("No connection");
  await db.insert(bindings).values({
    ...who,
    sourceId: id,
    agentId: f.agent.id,
    preferences: { overrides: { [current.id]: { mode: "allow" } } },
  });
  const edit = await plan(1, [{ ...server, command: "new-command" }]);
  await review(edit);
  await apply(edit);
  await rollbackConfiguration(deps, who, id, { baseRevision: 2, revision: 1, confirm: true });
  const [settings] = await db.select().from(bindings);
  expect(settings?.preferences).toMatchObject({ overrides: { [current.id]: { mode: "disabled" } } });
  expect((await list())[0]).toMatchObject({ id: current.id, version: 3, spec: server });
});
test("collision, independent copy, explicit retirement, rollback and disconnect preserve scope", async () => {
  const { id, db, deps, who, plan, stage, apply, review, list, auth } = await fixture();
  const first = await plan(0, [template]);
  await stage(first, skill);
  await apply(first);
  const [r] = await list();
  if (!r) throw new Error("No skill");
  const duplicate = await plan(1, [{ ...template, id: "other" }], "delta");
  expect(duplicate.conflicts[0]?.reason).toBe("name_in_use");
  await expect(apply(duplicate)).rejects.toMatchObject({ code: "conflict" });
  const copy = await copyConfiguration(deps, who, id, { resourceId: r.id, name: "my-copy", baseRevision: 1 });
  expect(copy.id).not.toBe(id);
  const edit = {
    baseRevision: 1,
    content: "---\nname: my-copy\ndescription: A separate procedure.\n---\n\nChanged independently.",
    confirm: true,
  };
  await expect(editConfigurationCopy(deps, who, id, edit)).rejects.toMatchObject({ code: "not_found" });
  expect(await db.select().from(objects)).toHaveLength(2);
  const retire = await plan(1, []);
  await review(retire);
  await apply(retire);
  expect((await list())[0]?.retiredAt).toBeTruthy();
  await rollbackConfiguration(deps, who, id, { baseRevision: 2, revision: 1, confirm: true });
  expect((await list())[0]).toMatchObject({ id: r.id, retiredAt: null, version: 2 });
  expect(await disconnectPreview(deps, who, id)).toEqual({ revision: 3, resources: 1, agents: [] });
  await disconnectConfiguration(deps, who, id, { baseRevision: 3, confirm: true });
  expect(await editConfigurationCopy(deps, who, copy.id, edit)).toMatchObject({ revision: 2 });
  await expect(editConfigurationCopy(deps, who, copy.id, edit)).rejects.toMatchObject({ code: "stale_revision" });
  expect(await cleanConfigurationStaging(deps, new Date(Date.now() + 31 * 86400_000))).toMatchObject({ objects: 1 });
  expect(await db.select().from(objects).where(eq(objects.sourceId, copy.id))).toHaveLength(2);
  await expect(publishedSource(db, id, auth, [])).rejects.toMatchObject({ code: "invalid_credential" });
  expect(
    await db
      .select()
      .from(resources)
      .where(and(eq(resources.sourceId, copy.id), eq(resources.name, "my-copy"))),
  ).toHaveLength(1);
  expect((await db.select().from(sources).where(eq(sources.id, copy.id)))[0]).toMatchObject({
    kind: "copy",
    enabled: true,
    tokenHash: null,
  });
});

test("leaving an account deletes the personal library and its staged and published bytes only", async () => {
  const { db, plan, stage, apply, who, id } = await fixture(true);
  const first = await plan(0, [text]);
  await stage(first, guide);
  await apply(first);
  const pending = await plan(1, [template], "delta");
  await stage(pending, skill);
  const rows = await db.select().from(schema.configurationObjects);
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => f.platformBlobs.objects.has(r.blobKey))).toBe(true);
  const keep = "orgs/" + who.orgId + "/configuration/copies/" + crypto.randomUUID();
  await f.platformBlobs.put(keep, Buffer.from("unrelated"), { contentType: "text/plain" });
  await deleteAccount(db, who.userId);
  await drainOutbox(db, f.handlers);
  expect((await db.select().from(schema.configurationSources)).some((row) => row.id === id)).toBe(false);
  expect(rows.some((r) => f.platformBlobs.objects.has(r.blobKey))).toBe(false);
  expect(f.platformBlobs.objects.has(keep)).toBe(true);
});
