import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@agenteschat/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../src";
import { access } from "../src/studio/access";
import { active, decidePublication, releaseQueue, requestPublication } from "../src/studio/activation";
import { context } from "../src/studio/catalog";
import {
  describeDraft,
  differences,
  history,
  inspectSource,
  lifecycle,
  listDrafts,
  openDraft,
  rebaseDraft,
  restoreDraft,
  shareDraft,
} from "../src/studio/drafts";
import { acceptDraft, approveDraft, reviewDraft } from "../src/studio/review";
import { projectFixture } from "./studio-fixture";

test("private drafts recover, share only with source readers and reject stale writers and invalidated approvals", async () => {
  const f = await projectFixture();
  try {
    const { db, appId, admin, editor, second, viewer, open, edit, review, submit } = f;
    const branch = await open();
    const { draftId } = branch.ref;
    expect((await openDraft(db, editor, { appId, draftId, title: "Draft" })).head).toBe(branch.ref.expected);
    const changed = await edit(branch, "web/report.html", "Private report");
    const revision = changed.ref.expected;
    const read = { appId, revision, path: "web/report.html" };
    await expect(inspectSource(db, viewer, read, "read")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(inspectSource(db, second, read, "read")).rejects.toBeInstanceOf(NotFoundError);
    expect(await listDrafts(db, admin, appId)).toHaveLength(0);
    await expect(edit(branch, "web/report.html", "stale")).rejects.toBeInstanceOf(ConflictError);
    await expect(shareDraft(db, editor, { ...changed.ref, users: [viewer.userId] })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await shareDraft(db, editor, { ...changed.ref, users: [second.userId] });
    expect(await inspectSource(db, second, read, "read")).toMatchObject({ content: "Private report" });
    await expect(edit({ ...changed, actor: second }, "web/report.html", "other")).rejects.toBeInstanceOf(NotFoundError);
    await lifecycle(db, editor, { ...changed.ref, state: "suspend" });
    expect(await describeDraft(db, editor, appId, draftId)).toMatchObject({ state: "sleeping", head: revision });
    await lifecycle(db, editor, { ...changed.ref, state: "resume" });
    await submit(changed);
    const approved = await review(changed);
    const later = await edit(changed, "web/extra.html", "Added later");
    await expect(acceptDraft(db, admin, approved)).rejects.toBeInstanceOf(NotFoundError);
    await submit(later);
    await expect(acceptDraft(db, admin, approved)).rejects.toBeInstanceOf(ConflictError);
    await expect(acceptDraft(db, admin, { ...approved, expected: later.ref.expected })).rejects.toBeInstanceOf(
      ConflictError,
    );
    const restored = await restoreDraft(db, editor, { ...later.ref, target: revision });
    expect(restored.head).not.toBe(revision);
    expect(await differences(db, editor, appId, revision, restored.head)).toMatchObject({ total: 0 });
    expect((await history(db, editor, appId, draftId)).items.length).toBe(3);
    await lifecycle(db, editor, { ...changed.ref, expected: restored.head, state: "discard" });
    expect(await listDrafts(db, second, appId)).toHaveLength(0);
    await expect(inspectSource(db, second, read, "read")).rejects.toBeInstanceOf(NotFoundError);
  } finally {
    await f.close();
  }
});

test("the queue recomputes independent changes on the current base, binds reviews to it and separates publication", async () => {
  const f = await projectFixture();
  try {
    const { db, admin, editor, second, viewer, appId, open, edit, submit, review } = f;
    const first = await edit(await open(editor), "web/one.html", "One");
    const other = await edit(await open(second), "web/two.html", "Two");
    await submit(first);
    await submit(other);
    const a = await review(first),
      b = await review(other);
    await expect(approveDraft(db, editor, a)).rejects.toBeInstanceOf(ForbiddenError);
    const one = await acceptDraft(db, admin, a);
    expect(one.state).toBe("accepted");
    expect(await acceptDraft(db, admin, a)).toMatchObject({
      state: "accepted",
      version: (await context(db, admin, appId)).head,
    });
    await expect(acceptDraft(db, admin, b)).rejects.toBeInstanceOf(ConflictError);
    const refreshed = await reviewDraft(db, admin, other.ref);
    expect(refreshed).toMatchObject({ approved: false, changed: ["web/two.html"] });
    const accepted = await acceptDraft(db, admin, await review(other));
    if (accepted.state !== "accepted") throw Error("Not integrated");
    const revision = accepted.version;
    expect((await context(db, viewer, appId)).releaseId).toBeNull();
    for (const name of ["one", "two"])
      expect(await inspectSource(db, editor, { appId, revision, path: `web/${name}.html` }, "read")).toMatchObject({
        size: 3,
      });
    const publish = { appId, expected: null, version: revision, key: randomUUID() };
    const job = await requestPublication(db, editor, publish);
    expect(job.state).toBe("approval");
    expect(await requestPublication(db, editor, publish)).toEqual(job);
    await expect(requestPublication(db, editor, { ...publish, version: a.expected })).rejects.toBeInstanceOf(
      ConflictError,
    );
    const approval = (await releaseQueue(db, admin, appId)).jobs[0]?.approval ?? "";
    await expect(decidePublication(db, admin, appId, job.jobId, "stale", true)).rejects.toBeInstanceOf(ConflictError);
    await expect(decidePublication(db, editor, appId, job.jobId, approval, true)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const decide = () => decidePublication(db, admin, appId, job.jobId, approval, true);
    const results = await Promise.all([decide(), decide()]);
    expect(results[0]?.releaseId).toBeTruthy();
    expect(results[1]?.releaseId).toEqual(results[0]?.releaseId);
    expect((await releaseQueue(db, admin, appId)).releases).toHaveLength(1);
    await expect(releaseQueue(db, viewer, appId)).rejects.toBeInstanceOf(ForbiddenError);
  } finally {
    await f.close();
  }
});
test("a conflicting file needs an explicit choice, without delaying other ready drafts", async () => {
  const f = await projectFixture();
  try {
    const { db, admin, appId, editor, second, open, edit, review, submit, accept } = f;
    const path = "web/report.html";
    const a = await edit(await open(editor), path, "Rule one");
    const b = await edit(await open(second), path, "Rule two");
    await submit(b);
    const old = await review(b);
    const current = await accept(a);
    expect(await acceptDraft(db, admin, old)).toMatchObject({
      state: "conflict",
      conflicts: [path],
      canPublish: false,
      currentMain: current,
    });
    await expect(rebaseDraft(db, second, { ...b.ref, main: current, decisions: [] })).rejects.toBeInstanceOf(
      ConflictError,
    );
    const ready = await accept(await edit(await open(editor), "web/other.html", "Independent"));
    await expect(
      rebaseDraft(db, second, { ...b.ref, main: current, decisions: [{ path, keep: "mine" }] }),
    ).rejects.toBeInstanceOf(ConflictError);
    const saved = await rebaseDraft(db, second, {
      ...b.ref,
      main: ready,
      decisions: [{ path, keep: "manual", content: "Both rules" }],
    });
    const next = await accept({ ...b, ref: { ...b.ref, expected: saved.head } });
    expect(await inspectSource(db, editor, { appId, revision: next, path }, "read")).toMatchObject({
      content: "Both rules",
    });
    expect(await inspectSource(db, editor, { appId, revision: next, path: "web/other.html" }, "read")).toMatchObject({
      content: "Independent",
    });
  } finally {
    await f.close();
  }
});

test("bad builds and unverified schema changes leave the frontend online and rollback preserves records", async () => {
  const f = await projectFixture();
  try {
    const { db, orgId, admin, appId, editor, accept, edit, open, publish, submit } = f;
    const v1 = await accept(await open());
    const r1 = await publish(v1);
    const state = async () => active(db, (await access(db, editor, appId)).app);
    const missing = await edit(await open(), "web/index.html", null);
    await submit(missing);
    await expect(reviewDraft(db, admin, missing.ref)).rejects.toBeInstanceOf(ValidationError);
    expect((await state()).release.id).toBe(r1);
    const altered = await edit(await open(), "migrations/0001_example.sql", "create table work (id uuid primary key);");
    await submit(altered);
    expect(await reviewDraft(db, admin, altered.ref)).toMatchObject({
      status: "external",
      code: "isolated_checks_required",
      canPublish: false,
    });
    expect((await state()).version.sha).toBe(v1);
    const v2 = await accept(await edit(await open(), "web/index.html", "<main>Revision 2</main>"));
    const r2 = await publish(v2, r1);
    expect((await state()).version.sha).toBe(v2);
    const record = {
      orgId,
      appId,
      environment: "production",
      collection: "work",
      id: randomUUID(),
      ownerId: editor.userId,
      fields: { title: "Synthetic" },
    };
    await db.insert(schema.studioRecords).values(record);
    await expect(
      requestPublication(db, admin, { appId, version: v1, target: r1, expected: r1, key: randomUUID() }),
    ).rejects.toBeInstanceOf(ConflictError);
    const r3 = await publish(v1, r2, r1);
    expect((await state()).release).toMatchObject({ sha: v1, id: r3, restored: r1, previous: r2 });
    expect(await db.select().from(schema.studioRecords)).toMatchObject([record]);
    expect((await releaseQueue(db, admin, appId)).releases.map((r) => r.id)).toEqual([r3, r2, r1]);
    expect((await context(db, admin, appId)).head).toBe(v2);
  } finally {
    await f.close();
  }
});
