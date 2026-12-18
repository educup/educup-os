import { expect, test } from "bun:test";
import { createIssue, githubTaskMatches, updateIssue } from "../src";
import { addMember, setup } from "./fixtures";

test("GitHub matches respect task audience, owner/repo, resource kind and membership in the same batch", async () => {
  const f = await setup();
  try {
    const { db, pubsub, org, owner } = f;
    const member = await addMember(db, org.id, "member", "Bia");
    const actor = { type: "person" as const, userId: owner.id };
    const githubUrl = "https://github.com/Org/Repo/issues/13?ref=1";
    const secret = await createIssue({ db, pubsub }, actor, org.id, {
      title: "Private",
      githubUrl,
      audience: { mode: "people", userIds: [owner.id] },
    });
    const pr = "https://github.com/org/repo/pull/13";
    const visible = await createIssue({ db, pubsub }, actor, org.id, { title: "Visible" });
    await updateIssue({ db, pubsub }, actor, org.id, visible.id, { addPullRequest: { number: 13, url: pr } });
    const lookup = (url: string, user = member.id) => githubTaskMatches(db, org.id, user, url);
    const [match, hidden, linked, other] = await Promise.all([
      lookup(githubUrl, owner.id),
      lookup(githubUrl),
      lookup(pr + "#discussion_r1"),
      lookup(pr.replace("/org/", "/other/")),
    ]);
    expect(match.map((m) => m.number)).toEqual([secret.number]);
    expect(hidden).toEqual([]);
    expect(linked.map((m) => m.number)).toEqual([visible.number]);
    expect(other).toEqual([]);
  } finally {
    await f.close();
  }
});

test("concurrent create and attachment reserve the same primary issue once without exposing a matching task", async () => {
  const f = await setup();
  try {
    const { db, pubsub, org, owner } = f;
    const actor = { type: "person" as const, userId: owner.id };
    const githubUrl = "https://github.com/org/repo/issues/14";
    const task = await createIssue({ db, pubsub }, actor, org.id, { title: "Other" });
    const writes = await Promise.allSettled([
      createIssue({ db, pubsub }, actor, org.id, { title: "Hidden title", githubUrl }),
      updateIssue({ db, pubsub }, actor, org.id, task.id, {
        githubUrl: "https://github.com/Org/Repo/issues/14#issuecomment-1",
      }),
    ]);
    expect(writes.filter((w) => w.status === "fulfilled")).toHaveLength(1);
    expect(writes.filter((w) => w.status === "rejected").map((w) => String(w.reason))).toEqual([
      "ConflictError: This GitHub link cannot be used for this task",
    ]);
    expect(await githubTaskMatches(db, org.id, owner.id, githubUrl)).toHaveLength(1);
  } finally {
    await f.close();
  }
});

import { schema } from "@agenteschat/db";
import { createIssueProject, listIssues } from "../src";

test("GitHub board filters run before the cap, preserve reader ACL and show safe sync health only", async () => {
  const f = await setup();
  try {
    const { db, pubsub, org, owner } = f;
    const member = await addMember(db, org.id, "member", "Ada");
    const actor = { type: "person" as const, userId: owner.id };
    const project = await createIssueProject({ db, pubsub }, owner.id, org.id, { name: "Library" });
    const task = await createIssue({ db, pubsub }, actor, org.id, {
      title: "Issue title",
      projectId: project.id,
      githubUrl: "https://github.com/team/library/issues/23",
      pullRequestUrl: "https://github.com/team/app/pull/22",
    });
    const scope = { orgId: org.id, provider: "github", connectionId: "123" };
    const lastSuccess = new Date();
    await db.insert(schema.projectIntegrations).values({
      ...scope,
      projectId: project.id,
      remoteProject: "PN123",
      mode: "two-way",
      state: "active",
      settings: { secret: "hidden" },
      lastSuccess,
    });
    await db
      .insert(schema.taskExternalLinks)
      .values({ ...scope, resourceId: "I1", taskId: task.id, destination: "R1", base: {}, revision: "1" });
    await createIssue({ db, pubsub }, actor, org.id, { title: "Other task" });
    const filtered = (q: string) => listIssues(db, actor, org.id, { q, limit: 1 });
    for (const q of ["provider:github", "repo:TEAM/APP", "repo:team/library title", "has:pr", "sync:active"]) {
      const [match] = await filtered(q);
      expect(match?.id).toBe(task.id);
      expect(match?.githubSync).toEqual({ draft: false, state: "active", lastSuccess: lastSuccess.toISOString() });
    }
    await db.insert(schema.projectSyncEvents).values({
      ...scope,
      delivery: "abc",
      actorId: owner.id,
      resourceId: "I1",
      origin: "local",
      conflict: { secret: "ignore" },
      checkpoint: "conflict",
    });
    expect((await filtered("sync:conflict"))[0]?.githubSync?.state).toBe("conflict");
    expect(await filtered("sync:active")).toEqual([]);
    await createIssue({ db, pubsub }, actor, org.id, {
      title: "Private",
      githubUrl: "https://github.com/team/secret/issues/1",
      audience: { mode: "people", userIds: [owner.id] },
    });
    expect(await listIssues(db, { type: "person", userId: member.id }, org.id, { q: "repo:team/secret" })).toEqual([]);
  } finally {
    await f.close();
  }
});
