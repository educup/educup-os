import { type Database, desc, type Executor, eq, isNull, sql } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import {
  type Access,
  access,
  type Caller,
  checkRevision,
  commits,
  credentials,
  type Draft,
  draftRunning,
  drafts,
  event,
  type Files,
  id,
  jobs,
  label,
  need,
  policy,
  scoped,
  scopeOf,
  sha,
  uuid,
  version,
} from "./access";
import { inspectRepository } from "./manifest";
import { block, install } from "./registry";
import {
  applyEdits,
  archive,
  combine,
  compare,
  draftFor,
  edits,
  filePath,
  fingerprint,
  limits,
  readFile,
  search,
  seeDraft,
  snapshot,
  studioCheckpoint,
  tree,
  visibleCommit,
} from "./source";

export const ref = z.object({ appId: uuid, draftId: uuid }).strict();
export const newDraft = ref.extend({ title: label, base: sha.optional() });
export const update = ref.extend({ expected: sha });
export const change = update.extend({ changes: edits, message: label });
export const restore = update.extend({ target: sha });
export const manage = update.extend({
  state: z.enum(["resume", "suspend", "discard", "submit", "withdraw", "checkpoint"]),
});
export const share = update.extend({ users: z.array(id).max(32) });
export const components = update.extend({ items: z.array(block).min(1).max(20), apply: z.boolean() });
export const resolve = update.extend({
  main: sha,
  decisions: z
    .array(
      z
        .object({
          path: filePath,
          keep: z.enum(["mine", "main", "manual"]),
          content: z.string().max(limits.oneFile).nullable().optional(),
        })
        .strict(),
    )
    .max(200),
});
export const readSource = z
  .object({
    appId: uuid,
    revision: sha,
    offset: version.optional(),
    limit: z.number().int().min(1).max(limits.read).optional(),
    path: filePath.optional(),
    query: z.string().max(128).optional(),
    prefix: z.string().max(160).optional(),
  })
  .strict();

function brief(d: Draft) {
  return {
    draftId: d.id,
    appId: d.appId,
    title: d.title,
    ownerId: d.ownerId,
    agentId: d.agentId,
    branch: d.branch,
    base: d.base,
    head: d.head,
    state: d.state,
    conflicts: d.conflicts,
    updatedAt: d.updatedAt.toISOString(),
    runtime:
      typeof d.runtime.expiresAt === "string" && Date.parse(d.runtime.expiresAt) > Date.now() ? "ready" : "stopped",
  };
}
export async function listDrafts(db: Database, actor: Caller, appId: string) {
  const a = await access(db, actor, appId);
  need(a, "source");
  const all = await db.select().from(drafts).where(scoped(drafts, a.app)).orderBy(desc(drafts.updatedAt));
  return all
    .filter((d) => seeDraft(a, d) && d.state !== "discarded")
    .map((d) => ({ ...brief(d), editable: seeDraft(a, d, true) }));
}
export async function openDraft(db: Database, actor: Caller, input: z.infer<typeof newDraft>) {
  const { appId, draftId, title, base } = newDraft.parse(input);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "edit", "source");
    const { app } = a;
    const [previous] = await tx
      .select()
      .from(drafts)
      .where(scoped(drafts, app, eq(drafts.id, draftId)));
    if (previous) {
      if (
        !seeDraft(a, previous) ||
        previous.ownerId !== actor.userId ||
        previous.agentId !== (actor.principal?.id ?? null)
      )
        throw new NotFoundError();
      if (title !== previous.title || (base && base !== previous.base) || previous.state === "discarded")
        throw new ConflictError("Choose a fresh draft identifier");
      return brief(previous);
    }
    if (base) checkRevision(app.head, base);
    const [counts] = await tx
      .select({ n: sql<number>`count(*)::integer` })
      .from(drafts)
      .where(
        scoped(drafts, app, eq(drafts.ownerId, actor.userId), sql`${drafts.state} not in ('discarded','accepted')`),
      );
    if ((counts?.n ?? 0) >= 20) throw new ConflictError("Finish or discard another draft first", "draft_limit");
    const [d] = await tx
      .insert(drafts)
      .values({
        ...scopeOf(app),
        id: draftId,
        ownerId: actor.userId,
        agentId: actor.principal?.id,
        title,
        branch: `apps/${appId}/${draftId}`,
        head: app.head,
        base: app.head,
        state: "active",
      })
      .returning();
    if (!d) throw new ConflictError("Could not open draft");
    await event(tx, actor, appId, "draft_create", { draftId, revision: d.head });
    return brief(d);
  });
}

export async function describeDraft(db: Database, actor: Caller, appId: string, draftId: string) {
  const a = await access(db, actor, appId);
  const d = await draftFor(db, a, draftId);
  const head = await snapshot(db, a.app, d.head);
  const status = inspectRepository(head.files);
  const mine = seeDraft(a, d, true);
  return {
    ...brief(d),
    main: a.app.head,
    editable: mine,
    sharedWith: mine ? d.sharedWith : [],
    project: status,
    rights: [...a.rights],
    map: tree(head.files, "", 0, 20),
    changes: compare((await snapshot(db, a.app, d.base)).files, head.files).total,
  };
}
export async function inspectSource(
  db: Database,
  actor: Caller,
  input: z.input<typeof readSource>,
  mode: "tree" | "read" | "search" | "archive",
) {
  const { appId, path, revision, offset, limit, query, prefix } = readSource.parse(input);
  const a = await access(db, actor, appId);
  const { files } = await visibleCommit(db, a, revision);
  switch (mode) {
    case "tree":
      return tree(files, query, offset, limit);
    case "read":
      if (!path) throw new ValidationError("Select a file");
      return readFile(files, path, offset, limit);
    case "search":
      if (!query?.trim()) throw new ValidationError("Enter a search term");
      return search(files, query, prefix, offset);
    case "archive":
      await event(db, actor, appId, "source_export", { revision });
      return { archive: archive(files).toString("base64"), revision };
  }
}

export async function history(db: Database, actor: Caller, appId: string, draftId?: string, offset = 0) {
  const a = await access(db, actor, appId);
  need(a, "source");
  if (draftId) await draftFor(db, a, draftId);
  const c = commits;
  const rows = await db
    .select({
      sha: c.sha,
      parent: c.parent,
      draftId: c.draftId,
      message: c.message,
      author: c.actorId,
      createdAt: c.createdAt,
      gitSha: c.gitSha,
    })
    .from(c)
    .where(scoped(c, a.app, draftId ? eq(c.draftId, draftId) : isNull(c.draftId)))
    .orderBy(desc(c.createdAt), desc(c.sha))
    .offset(offset)
    .limit(51);
  return { items: rows.slice(0, 50), next: rows.length > 50 ? offset + 50 : null };
}

export async function differences(
  db: Database,
  actor: Caller,
  appId: string,
  before: string,
  after: string,
  offset = 0,
  path?: string,
) {
  const a = await access(db, actor, appId);
  const from = await visibleCommit(db, a, before);
  const to = await visibleCommit(db, a, after);
  return compare(from.files, to.files, offset, path);
}

export async function invalidatePreview(tx: Executor, d: Draft) {
  await tx
    .update(credentials)
    .set({ revokedAt: new Date() })
    .where(scoped(credentials, d, isNull(credentials.revokedAt), sql`${credentials.binding}->>'draftId'=${d.id}`));
}
export async function updateDraft(
  tx: Database,
  a: Access,
  d: Draft,
  set: Partial<typeof drafts.$inferInsert>,
  action: string,
) {
  const now = new Date();
  const live =
    action === "checkpoint" &&
    draftRunning(d) &&
    typeof d.runtime.generation === "string" &&
    typeof d.runtime.expiresAt === "string" &&
    Date.parse(d.runtime.expiresAt) > now.getTime();
  const [saved] = await tx
    .update(drafts)
    .set({ reviews: {}, runtime: live ? d.runtime : {}, conflicts: [], updatedAt: now, ...set })
    .where(scoped(drafts, d, eq(drafts.id, d.id), eq(drafts.head, d.head)))
    .returning();
  if (!saved) throw new ConflictError("Draft changed", "draft_conflict");
  if (!live) await invalidatePreview(tx, d);
  // Only update an already-running, zero-cost preview. A cold start or a changed dependency recipe
  // requires an explicit open. Superseded checkpoints must never restore older files over newer work.
  else if (d.runtime.live === true) {
    const warm = d.runtime.generation;
    const p = { appId: d.appId, draftId: d.id, expected: saved.head, warm };
    const kind = "open",
      key = "live-" + saved.head + "-" + warm;
    await tx
      .update(jobs)
      .set({ state: "cancelled", updatedAt: now })
      .where(
        scoped(
          jobs,
          d,
          eq(jobs.kind, kind),
          eq(jobs.state, "queued"),
          sql`${jobs.request}->>'draftId'=${d.id} and ${jobs.request}->>'warm' is not null`,
        ),
      );
    await tx
      .insert(jobs)
      .values({
        ...scopeOf(d),
        actorId: a.actor.userId,
        kind,
        environment: "draft",
        requestKey: key,
        estimatedCents: 0,
        state: "queued",
        fingerprint: fingerprint({ kind, p: { ...p, kind, key } }),
        request: {
          ...p,
          revision: a.app.revision,
          policy: (await policy(tx, d.orgId)).revision,
          client: a.actor.principal?.id ?? null,
        },
      })
      .onConflictDoNothing();
  }
  await event(tx, a.actor, d.appId, action, { draftId: d.id, revision: saved.head });
  return brief(saved);
}
async function editing(tx: Database, actor: Caller, input: z.infer<typeof update>) {
  const { appId, draftId, expected } = input;
  const a = await access(tx, actor, appId, true);
  need(a, "edit", "source");
  const d = await draftFor(tx, a, draftId, true);
  if (expected !== d.head)
    throw new ConflictError("Draft changed. Load the latest checkpoint before editing.", "draft_conflict", {
      current: d.head,
      base: d.base,
      draftId,
    });
  return { a, d };
}
async function save(tx: Database, a: Access, d: Draft, files: Files, message: string, base = d.base) {
  const head = await studioCheckpoint(tx, a.actor, d.appId, files, { draftId: d.id, parent: d.head, message });
  return updateDraft(tx, a, d, { head, base, state: "active" }, "checkpoint");
}
export async function editFiles(db: Database, actor: Caller, input: z.infer<typeof change>) {
  const parsed = change.parse(input);
  return db.transaction(async (tx) => {
    const { a, d } = await editing(tx, actor, parsed);
    const { files } = await snapshot(tx, d, d.head);
    if (parsed.changes.some((e) => e.path.toLowerCase().startsWith(".github/")))
      throw new ForbiddenError("Manage workflows directly in the repository");
    return save(tx, a, d, applyEdits(files, parsed.changes), parsed.message);
  });
}
export async function restoreDraft(db: Database, actor: Caller, input: z.infer<typeof restore>) {
  const parsed = restore.parse(input);
  return db.transaction(async (tx) => {
    const { a, d } = await editing(tx, actor, parsed);
    const c = await visibleCommit(tx, a, parsed.target);
    return save(tx, a, d, c.files, `Restore ${c.sha.slice(0, 12)}`);
  });
}

export async function lifecycle(db: Database, actor: Caller, input: z.infer<typeof manage>) {
  const parsed = manage.parse(input);
  return db.transaction(async (tx) => {
    const { a, d } = await editing(tx, actor, parsed);
    const state = parsed.state;
    const currentState = d.state;
    if (state === "checkpoint") return save(tx, a, d, (await snapshot(tx, d, d.head)).files, "Save checkpoint");
    if (state === "submit" && d.state === "conflict")
      throw new ConflictError("Resolve the conflicts before submitting", "draft_conflict", { paths: d.conflicts });
    if (
      (state === "submit" && currentState === "submitted") ||
      (state === "resume" && currentState === "active") ||
      (state === "suspend" && currentState === "sleeping")
    )
      return brief(d);
    if ((state === "resume" && d.state !== "sleeping") || (state === "withdraw" && d.state !== "submitted"))
      throw new ConflictError("Draft is in a different state");
    return updateDraft(
      tx,
      a,
      d,
      {
        state:
          state === "submit"
            ? "submitted"
            : state === "suspend"
              ? "sleeping"
              : state === "discard"
                ? "discarded"
                : "active",
        ...(state === "discard" ? { sharedWith: [] } : {}),
        ...(state === "suspend" ? { runtime: { suspended: d.runtime.sandboxId } } : {}),
      },
      `draft_${state}`,
    );
  });
}
export async function shareDraft(db: Database, actor: Caller, input: z.infer<typeof share>) {
  const parsed = share.parse(input);
  return db.transaction(async (tx) => {
    const { a, d } = await editing(tx, actor, parsed);
    for (const userId of parsed.users) {
      const other = await access(tx, { userId, orgId: actor.orgId }, d.appId);
      need(other, "source");
    }
    return updateDraft(tx, a, d, { sharedWith: [...new Set(parsed.users)] }, "draft_share");
  });
}
export async function addComponents(db: Database, actor: Caller, input: z.infer<typeof components>) {
  const parsed = components.parse(input);
  return db.transaction(async (tx) => {
    const { a, d } = await editing(tx, actor, parsed);
    const c = await snapshot(tx, d, d.head);
    const { files, ...result } = install(c.files, parsed.items, parsed.apply);
    if (!parsed.apply || !result.changed.length) return { ...brief(d), ...result };
    return { ...(await save(tx, a, d, files, "Update selected components")), ...result };
  });
}
export async function rebaseDraft(db: Database, actor: Caller, input: z.infer<typeof resolve>) {
  const parsed = resolve.parse(input);
  return db.transaction(async (tx) => {
    const { a, d } = await editing(tx, actor, parsed);
    checkRevision(a.app.head, parsed.main);
    const [base, head, main] = await Promise.all([
      snapshot(tx, d, d.base),
      snapshot(tx, d, d.head),
      snapshot(tx, d, parsed.main),
    ]);
    const { files, conflicts } = combine(base.files, head.files, main.files);
    const choices = new Map(parsed.decisions.map((v) => [v.path, v]));
    if (
      parsed.decisions.length !== conflicts.length ||
      choices.size !== conflicts.length ||
      conflicts.some((p) => !choices.has(p))
    )
      throw new ConflictError("Resolve every changed path against this base", "draft_conflict", {
        paths: conflicts,
        current: parsed.main,
      });
    for (const decision of parsed.decisions) {
      const { path, keep } = decision;
      if (path.toLowerCase().startsWith(".github/") && keep !== "main") throw new ForbiddenError();
      if (keep === "main") continue;
      const content = keep === "manual" ? decision.content : Object.hasOwn(head.files, path) ? head.files[path] : null;
      if (content === undefined) throw new ValidationError("Supply a manual edit or choose a version");
      if (content === null) delete files[path];
      else files[path] = content;
    }
    return save(tx, a, d, files, `Reconcile with ${parsed.main.slice(0, 12)}`, parsed.main);
  });
}
