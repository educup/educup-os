import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { createGitHubProject } from "../src/git/github-project-create";
import {
  discoverGitHubProjects,
  githubProjects,
  privateProjectView,
  publishProjectTask,
} from "../src/git/github-projects";
import { updateIssue } from "../src/issues";
import { reconcileTitles } from "../src/project-reconcile";
import { compareFields } from "../src/project-sync";
import { queuedTaskFields, queueTaskFields } from "../src/project-sync-outbox";
import {
  listProjectConflicts,
  projectSyncStatus,
  resolveProjectConflict,
  runProjectSync,
  setProjectSyncState,
  wakeProjectSync,
} from "../src/project-sync-worker";
import { addMember, setup } from "./fixtures";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const app = () => ({
  appId: "12",
  privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
  slug: "test",
  webhookSecret: "test-only",
});
const info = { hasNextPage: false, endCursor: null };
const issue = {
  id: "I",
  url: "https://github.com/educup/repo/issues/1",
  title: "Issue title",
  body: "Markdown",
  repository: { id: "R", visibility: "PUBLIC" },
};
const project = { number: 3, id: "P", public: true, title: "Work" };
const repo = {
  id: "R",
  visibility: "PUBLIC",
  nameWithOwner: "educup/repo",
  owner: { login: "educup" },
  isArchived: false,
};
const mappings = {
  description: "both",
  includeDrafts: true,
  repositoryPolicy: "draft",
  assignees: "inbound",
  parent: "inbound",
  labels: { direction: "both", byRepository: { R: { Action: "L" } } },
  status: { id: "S", direction: "both", options: { todo: "1", done: "2" } },
  dueDate: { id: "D", direction: "inbound" },
} as const;
async function fixture(publishIssueState = false, relations = false) {
  const links = relations ? ("both" as const) : ("inbound" as const);
  const selected = { ...mappings, publishIssueState, iteration: "F", parent: links, assignees: links };
  const f = await setup();
  const db = f.db,
    orgId = f.org.id,
    actorId = f.owner.id,
    projectId = Bun.randomUUIDv7();
  await db.insert(schema.githubAppInstallations).values({
    orgId,
    installationId: 12,
    accountLogin: "educup",
    accountType: "Organization",
    createdByUserId: actorId,
  });
  await db.insert(schema.issueProjects).values({ orgId, id: projectId, name: "Local" });
  const records: string[] = [];
  const state = {
    large: false,
    creationTimeout: false,
    publishTimeout: false,
    onPage: undefined as (() => Promise<void>) | undefined,
    showDraft: false,
    assigned: true,
    outside: true,
    writable: true,
    eligible: true,
    privateParent: false,
    attached: false,
    confirm: true,
    issueState: "OPEN",
    partialPeople: false,
    hierarchy: false,
    label: true,
    body: "Markdown",
    status: "2",
    date: "2026-12-01",
    failAttach: false,
    private: false,
  };
  const people = () => ({
    pageInfo: { ...info, hasNextPage: state.partialPeople },
    nodes: [
      ...(state.assigned ? [{ id: "U", databaseId: 123, login: "other" }] : []),
      ...((relations ? state.outside : state.assigned) ? [{ id: "X", databaseId: 124, login: "not-verified" }] : []),
    ],
  });
  const http = {
    apiUrl: "https://api.github.test",
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/app/installations/12"))
        return Response.json({
          permissions: { issues: "write", organization_projects: "write" },
          events: ["projects_v2_item"],
        });
      if (String(url).endsWith("/access_tokens"))
        return Response.json({ token: "test", expires_at: new Date(Date.now() + 3600000).toISOString() });
      if (String(url).includes("/installation/repositories"))
        return Response.json({
          total_count: 2,
          repositories: ["public", "private"].map((visibility) => ({
            visibility,
            node_id: visibility === "public" ? "R" : "other",
            full_name: "educup/repo",
            archived: false,
            owner: repo.owner,
            has_issues: true,
          })),
        });
      const { query, variables } = JSON.parse(String(init?.body));
      const op = query.split(" ")[1].split("(")[0];
      records.push(op);
      const result = (data: unknown) => Response.json({ data });
      switch (op) {
        case "ProjectOwner":
          return result({ organization: { id: "O", login: "educup" } });
        case "NewBoard":
          if (state.creationTimeout) throw Error("timeout");
          return result({ createProjectV2: { projectV2: { id: "NEW", title: "Local", number: 44, public: false } } });
        case "CheckBoard":
          return result({
            organization: {
              projectV2: { id: "NEW", title: "Local", number: 44, public: false, items: { totalCount: 0 } },
            },
          });
        case "PublishBoard":
          if (state.publishTimeout) throw Error("timeout");
          return result({ updateProjectV2: { projectV2: { id: "NEW", title: "Local", number: 44, public: true } } });
        case "Labels":
          return result({ nodes: [{ id: "R", labels: { nodes: [{ id: "L", name: "Task" }] } }] });
        case "Projects":
          return result({
            organization: { projectsV2: { nodes: [project, { ...project, public: false }], pageInfo: info } },
          });
        case "Fields":
          return result({
            organization: {
              projectV2: {
                ...project,
                fields: {
                  nodes: [{ id: "S", name: "Stage", dataType: "SINGLE_SELECT", options: [{ id: "1", name: "Ready" }] }],
                  pageInfo: info,
                },
              },
            },
          });
        case "PublicProject":
          if (state.large) {
            const page = Number(variables.cursor ?? 0);
            return result({
              organization: {
                projectV2: {
                  ...project,
                  items: {
                    pageInfo: { hasNextPage: page < 41, endCursor: String(page + 1) },
                    nodes: Array.from({ length: 25 }, (_, n) => {
                      const id = n === 0 ? "shared" : String(25 * page + n);
                      return {
                        id: "card" + id,
                        content: { ...issue, __typename: "Issue", id, state: id === "1049" ? "OPEN" : "CLOSED" },
                      };
                    }),
                  },
                },
              },
            });
          }
          await state.onPage?.();
          return result({
            organization: {
              projectV2: {
                ...project,
                public: !state.private,
                items: {
                  pageInfo: info,
                  nodes: [
                    {
                      id: "item",
                      content: {
                        ...issue,
                        __typename: "Issue",
                        state: state.issueState,
                        body: state.body,
                        viewerCanUpdate: state.writable,
                        locked: false,
                        parent:
                          state.hierarchy && (!relations || state.attached)
                            ? { id: "parent", repository: issue.repository }
                            : null,
                        repository: {
                          ...issue.repository,
                          nameWithOwner: repo.nameWithOwner,
                          labels: { nodes: [{ id: "L" }] },
                        },
                        labels: { nodes: state.label ? [{ id: "L" }] : [], pageInfo: info },
                        assignees: people(),
                      },
                      fieldValues: {
                        nodes: [
                          { field: { id: "S" }, optionId: state.status },
                          { field: { id: "D" }, date: state.date },
                          {
                            field: { id: "F" },
                            title: "Sprint 4",
                            iterationId: "s4",
                            startDate: "2025-11-03",
                            duration: 14,
                          },
                        ],
                        pageInfo: info,
                      },
                    },
                    ...(state.hierarchy
                      ? [
                          {
                            id: "parent-card",
                            content: {
                              ...issue,
                              id: "parent",
                              title: "Parent",
                              url: "https://github.com/educup/repo/issues/55",
                              parent: relations ? null : { id: issue.id, repository: issue.repository },
                            },
                          },
                        ]
                      : []),
                    ...(state.showDraft
                      ? [
                          {
                            id: "extra",
                            content: { id: "E", title: "Draft", __typename: "DraftIssue", body: "A draft" },
                          },
                        ]
                      : []),
                  ],
                },
              },
            },
          });
        case "ProjectAssignable":
          expect(variables.repo).toBe("R");
          return result({
            node: {
              ...repo,
              assignableUsers: { pageInfo: info, nodes: state.eligible ? [{ id: "U", databaseId: 123 }] : [] },
            },
          });
        case "ProjectAddAssignees":
        case "ProjectRemoveAssignees":
          expect(variables.input.assignableId).toBe("I");
          expect(variables.input.assigneeIds).toEqual(["U"]);
          if (state.confirm) state.assigned = op === "ProjectAddAssignees";
          return result({ saved: { assignable: { id: "I", assignees: people() } } });
        case "ProjectParent":
          expect(variables.card).toBe("parent-card");
          return result({
            node: {
              id: "parent-card",
              project: { ...project, public: !state.privateParent },
              content: { id: "parent", repository: repo, viewerCanUpdate: true, locked: false },
            },
          });
        case "ProjectAddChild":
        case "ProjectRemoveChild":
          expect(variables.input.issueId).toBe("parent");
          expect(variables.input.subIssueId).toBe("I");
          state.attached = op === "ProjectAddChild";
          return result({
            saved: { issue: { id: "parent" }, subIssue: { id: "I", parent: state.attached ? { id: "parent" } : null } },
          });
        case "Label":
          expect(variables.input.labelIds).toEqual(["L"]);
          state.label = query.includes("addLabelsToLabelable");
          return result({ saved: { labelable: { id: "I" } } });
        case "PublishIssue":
          if (variables.input.body !== undefined) state.body = variables.input.body;
          if (variables.input.state) state.issueState = variables.input.state;
          return result({ updateIssue: { issue: { ...issue, body: state.body, state: state.issueState } } });
        case "SetField":
          state.status = variables.input.value.singleSelectOptionId;
          return result({ updateProjectV2ItemFieldValue: { projectV2Item: { id: "item" } } });
        case "Audience":
          return result({ organization: { projectV2: { ...project, public: !state.private } }, node: repo });
        case "Create":
          expect(variables.input.body).toBeUndefined();
          return result({
            createIssue: { issue: { ...issue, id: "new", url: "https://github.com/educup/repo/issues/2" } },
          });
        case "Attach":
          return state.failAttach
            ? new Response(null, { status: 502 })
            : result({
                addProjectV2ItemById: {
                  item: {
                    id: "newItem",
                    content: { ...issue, id: "new", url: "https://github.com/educup/repo/issues/2" },
                  },
                },
              });
        case "CurrentItem":
          return result({ node: { id: "draftItem", project, content: { id: "draft", title: "Selected", body: "" } } });
        case "Convert":
          return result({
            convertProjectV2DraftIssueItemToIssue: {
              item: {
                id: "draftItem",
                project,
                content: { ...issue, id: "converted", url: "https://github.com/educup/repo/issues/3" },
              },
            },
          });
        case "Draft":
          return result({ addProjectV2DraftIssue: { projectItem: { id: "draftItem", content: { id: "draft" } } } });
        default:
          throw Error("unexpected request");
      }
    }) as typeof fetch,
  };
  const access = { http, app };
  const input = { orgId, actorId, projectId, installation: "12", number: 3 };
  const ctx = { orgId, actorId, connectionId: "12", provider: "github", version: 1, remoteProject: "P" };
  const provider = githubProjects(db, access, {
    number: 3,
    active: async () => true,
    allowTitleWrites: true,
    destinations: new Set(["R"]),
    mappings: selected,
  });
  const sync = () =>
    reconcileTitles(db, provider, ctx, {
      projectId,
      mode: "two-way",
      destinations: ["R"],
      number: 3,
      mappings: selected,
    });
  return { f, db, access, records, state, input, sync, provider, ctx };
}

test("public discovery, import, merge, unknown options and independent edits", async () => {
  const { f, db, access, records, state, input, sync } = await fixture();
  try {
    expect(await projectSyncStatus(db, input)).toBeNull();
    const discovery = await discoverGitHubProjects(db, access, input);
    expect(discovery.labelsByRepository.R?.[0]?.name).toBe("Task");
    expect(discovery.grants.organization_projects).toBe("write");
    expect(discovery.projects).toHaveLength(1);
    expect(discovery.repositories).toEqual([{ id: "R", name: "educup/repo" }]);
    expect(discovery.fields[0]?.options[0]?.id).toBe("1");
    expect((await sync()).created).toBe(1);
    const row = async () =>
      (await db.select().from(schema.issues).where(eq(schema.issues.projectId, input.projectId)))[0];
    expect(await row()).toMatchObject({
      title: issue.title,
      labels: ["Action"],
      description: "Markdown",
      status: "done",
      dueDate: "2026-12-01",
    });
    const id = (await row())?.id;
    if (!id) throw Error("missing task");
    await updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: input.actorId }, input.orgId, id, {
      status: "todo",
    });
    state.body = "changed";
    expect(await sync()).toMatchObject({ updated: 1, published: 1 });
    expect(state.status).toBe("1");
    expect(records).not.toContain("PublishIssue");
    expect((await row())?.description).toBe("changed");
    state.status = "unknown";
    expect((await sync()).updated).toBe(0);
    expect((await row())?.status).toBe("todo");
    expect(records.filter((x) => x === "SetField")).toHaveLength(1);
    await updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: input.actorId }, input.orgId, id, {
      labels: ["internal only"],
    });
    expect((await sync()).published).toBe(1);
    expect(state.label).toBe(false);
    state.label = true;
    await sync();
    expect((await row())?.labels).toEqual(["internal only", "Action"]);
  } finally {
    await f.close();
  }
});

test("closing and reopening GitHub issues needs a separate opt-in and an explicit transition", async () => {
  const { f, db, provider, ctx, input, sync, state, records } = await fixture(true);
  try {
    const page = await provider.items(ctx);
    expect(page.items[0]?.fields).toMatchObject({ iteration: "Sprint 4", iterationId: "s4", issueState: "OPEN" });
    expect((await sync()).created).toBe(1);
    const [task] = await db.select().from(schema.issues);
    if (!task) throw Error("missing task");
    // The project column is initially Done but the underlying issue is still open.
    await sync();
    expect(records).not.toContain("PublishIssue");
    const change = (status: "todo" | "done") =>
      updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: input.actorId }, input.orgId, task.id, {
        status,
      });
    await change("todo");
    await sync();
    expect(records).not.toContain("PublishIssue");
    await change("done");
    await sync();
    expect(state.issueState).toBe("CLOSED");
    await change("todo");
    await sync();
    expect(state.issueState).toBe("OPEN");
    expect(records.filter((x) => x === "PublishIssue")).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test("explicit export checks scope and retries attachment without recreating the public issue", async () => {
  const { f, db, access, records, state, input, sync } = await fixture();
  try {
    await sync();
    const taskId = Bun.randomUUIDv7();
    const task = {
      orgId: input.orgId,
      id: taskId,
      number: 100,
      title: "Selected",
      description: "not for release",
      projectId: input.projectId,
      createdById: input.actorId,
      createdByType: "person",
    };
    await db.insert(schema.issues).values(task);
    const args = { ...input, expectedTitle: task.title, taskId, destination: "R", asDraft: false };
    const run = () => publishProjectTask(db, access, args);
    await expect(publishProjectTask(db, access, { ...args, destination: "other" })).rejects.toThrow("project.denied");
    state.private = true;
    await expect(run()).rejects.toThrow("project.denied");
    state.private = false;
    state.failAttach = true;
    await expect(run()).rejects.toThrow("project.unavailable");
    state.failAttach = false;
    expect((await run()).resourceId).toBe("new");
    // GitHub got the title and an empty body: the task's own description is published next, never a conflict.
    const [published] = await db
      .select()
      .from(schema.taskExternalLinks)
      .where(eq(schema.taskExternalLinks.taskId, taskId));
    expect(published?.base).toEqual({ title: "Selected", description: "" });
    const base = published?.base as Record<string, string>;
    expect(
      compareFields("two-way", { description: "both" }, base, { description: task.description }, { description: "" }),
    ).toEqual({ inbound: {}, outbound: { description: task.description }, conflicts: [] });
    // Publishing is the person's own act: their description is queued as their edit, the one path a pass may write by.
    const [row] = await db.select().from(schema.issues).where(eq(schema.issues.id, taskId));
    if (!row || !published) throw Error("missing published task");
    expect(await queuedTaskFields(db, row, published, input.actorId, { description: task.description })).toEqual(
      new Set(["description"]),
    );
    expect(records.filter((x) => x === "Create")).toHaveLength(1);
    expect(records.filter((x) => x === "Attach")).toHaveLength(2);
    const draftId = Bun.randomUUIDv7();
    await db.insert(schema.issues).values({ ...task, id: draftId, number: 101 });
    const configs = schema.projectIntegrations;
    const [config] = await db.select().from(configs).where(eq(configs.projectId, input.projectId));
    if (!config) throw Error("missing configuration");
    const request = { ...args, taskId: draftId, destination: null, asDraft: true };
    for (const policy of [
      { repositoryPolicy: "local" },
      { repositoryPolicy: "required" },
      { repositoryPolicy: "draft", includeDrafts: false },
    ]) {
      await db
        .update(configs)
        .set({ settings: { ...(config.settings as object), mappings: { ...mappings, ...policy } } })
        .where(eq(configs.projectId, input.projectId));
      const before = records.length;
      await expect(publishProjectTask(db, access, request)).rejects.toThrow("project.denied");
      expect(records).toHaveLength(before);
    }
    await db.update(configs).set({ settings: config.settings }).where(eq(configs.projectId, input.projectId));
    expect(await publishProjectTask(db, access, request)).toEqual({
      resourceId: "draft",
      itemId: "draftItem",
      url: null,
    });
    expect((await publishProjectTask(db, access, { ...args, taskId: draftId, convertDraft: true })).resourceId).toBe(
      "converted",
    );
    expect(
      (await db.select().from(schema.taskExternalLinks).where(eq(schema.taskExternalLinks.taskId, draftId)))[0]
        ?.resourceId,
    ).toBe("converted");
  } finally {
    await f.close();
  }
});

test("a reviewed public description can combine both drafts and converges without republishing", async () => {
  const { f, db, access, state, input, sync } = await fixture();
  try {
    await sync();
    await db.update(schema.issues).set({ description: "Local" }).where(eq(schema.issues.projectId, input.projectId));
    state.body = "Remote";
    await runProjectSync(db, access, input);
    const [conflict] = await listProjectConflicts(db, access, input);
    if (!conflict) throw Error("missing description");
    const chosen = "Local\n\nRemote";
    await resolveProjectConflict(db, access, {
      ...input,
      delivery: conflict.delivery,
      choices: { description: { merged: chosen } },
    });
    const [task] = await db.select().from(schema.issues).where(eq(schema.issues.projectId, input.projectId));
    expect(task?.description).toBe(chosen);
    expect(state.body).toBe(chosen);
    expect(await listProjectConflicts(db, access, input)).toEqual([]);
    await expect(
      resolveProjectConflict(db, access, { ...input, delivery: conflict.delivery, choices: { description: "remote" } }),
    ).rejects.toThrow("project.stale");
  } finally {
    await f.close();
  }
});

test("two replicas, wakeups, conflict resolution, stale choices and revocation", async () => {
  const { f, db, access, records, state, input, sync } = await fixture();
  try {
    await sync();
    const action = (action: "sync" | "pause" | "resume" | "disconnect") =>
      setProjectSyncState(db, { ...input, action });
    const run = () => runProjectSync(db, access, input);
    const field = () => listProjectConflicts(db, access, input);
    const row = async () =>
      (await db.select().from(schema.issues).where(eq(schema.issues.projectId, input.projectId)))[0];
    await db
      .update(schema.issues)
      .set({ description: "Local edit" })
      .where(eq(schema.issues.projectId, input.projectId));
    state.body = "Remote edit";
    const replicas = await Promise.all([run(), run()]);
    expect(replicas[0].completed + replicas[1].completed).toBe(1);
    expect(records.filter((op) => op === "PublicProject")).toHaveLength(2);
    expect((await run()).completed).toBe(0);
    const [conflict] = await field();
    if (!conflict) throw Error("missing conflict");
    expect(conflict.fields).toEqual([
      { field: "description", base: "Markdown", local: "Local edit", remote: "Remote edit" },
    ]);
    const resolve = (delivery: string) =>
      resolveProjectConflict(db, access, { ...input, delivery, choices: { description: "remote" } });
    state.body = "Newer edit";
    await expect(resolve(conflict.delivery)).rejects.toThrow("project.stale");
    await action("sync");
    await action("sync");
    expect((await projectSyncStatus(db, input))?.queued).toBe(true);
    expect((await run()).completed).toBe(1);
    expect((await run()).completed).toBe(0);
    const [latest] = await field();
    if (!latest) throw Error("missing conflict");
    expect((await resolve(latest.delivery)).resolved).toBe(true);
    expect((await row())?.description).toBe(state.body);
    expect(await field()).toEqual([]);
    expect(await action("pause")).toEqual({ state: "paused" });
    await expect(action("sync")).rejects.toThrow("project.denied");
    expect((await run()).completed).toBe(0);
    await action("resume");
    expect((await run()).completed).toBe(1);
    expect((await projectSyncStatus(db, input))?.activity.length).toBeGreaterThan(0);
    await action("disconnect");
    expect((await run()).completed).toBe(0);
    await action("resume");
    await db.delete(schema.githubAppInstallations);
    expect((await run()).failed).toBe(1);
    expect((await run()).failed).toBe(0);
  } finally {
    await f.close();
  }
});

test("the private view requires both principals and never creates searchable task records", async () => {
  const { f, db, access, state, input, sync } = await fixture();
  try {
    state.private = true;
    let permitted = true;
    const read = async <T>(query: string): Promise<T> => {
      if (query.includes("PrivateRepositories")) return { nodes: permitted ? [repo] : [] } as T;
      if (query.includes("query Projects("))
        return { organization: { projectsV2: { nodes: [{ ...project, public: false }], pageInfo: info } } } as T;
      const content = { __typename: "Issue", ...issue, title: "Private title", repository: repo };
      return {
        organization: {
          projectV2: {
            ...project,
            public: false,
            items: {
              nodes: [
                { id: "item", content },
                { id: "extra", content: { ...content, id: "not-installed" } },
              ],
              pageInfo: info,
            },
          },
        },
      } as T;
    };
    const show = () => privateProjectView(db, access, read, { ...input, remoteProject: "P" });
    expect((await privateProjectView(db, access, read, { ...input, number: undefined })).projects).toHaveLength(1);
    expect((await show()).items.map((item) => item.title)).toEqual(["Private title"]);
    permitted = false;
    expect((await show()).items).toHaveLength(0);
    await expect(sync()).rejects.toThrow("project.denied");
    expect(await db.select().from(schema.issues)).toHaveLength(0);
    expect(await db.select().from(schema.projectSyncEvents)).toHaveLength(0);
    expect(await db.select().from(schema.projectIntegrations)).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("draft opt-in and matching only verified membership after linking", async () => {
  const { f, db, state, input, sync } = await fixture();
  try {
    state.showDraft = true;
    expect((await sync()).created).toBe(2);
    expect((await projectSyncStatus(db, input))?.draftTaskIds).toHaveLength(1);
    expect(await db.select().from(schema.issueAssignees)).toHaveLength(0);
    const member = await addMember(db, input.orgId, "member", "other");
    const now = new Date();
    await db.insert(schema.accounts).values({
      userId: member.id,
      id: Bun.randomUUIDv7(),
      providerId: "github",
      accountId: "123",
      createdAt: now,
      updatedAt: now,
    });
    expect((await sync()).created).toBe(0);
    const a = schema.issueAssignees;
    const [inserted] = await db.select().from(a);
    if (!inserted) throw Error("missing imported person");
    expect(inserted.assigneeId).toBe(member.id);
    const assigned = async () => (await db.select().from(a)).map((row) => row.assigneeId).sort();
    const local = { orgId: input.orgId, issueId: inserted.issueId, assigneeType: "person", assigneeId: input.actorId };
    await db.insert(a).values([local, { ...local, assigneeType: "agent", assigneeId: "keep-agent" }]);
    state.assigned = false;
    state.partialPeople = true;
    await sync();
    expect(await assigned()).toContain(member.id);
    state.partialPeople = false;
    expect((await sync()).updated).toBe(1);
    expect(await assigned()).toEqual([input.actorId, "keep-agent"].sort());
    state.assigned = true;
    await sync();
    await db.delete(a).where(eq(a.assigneeId, member.id));
    await db.insert(a).values({ ...local, assigneeId: member.id });
    state.assigned = false;
    await sync();
    expect(await assigned()).toEqual([input.actorId, member.id, "keep-agent"].sort());
  } finally {
    await f.close();
  }
});

test("unapproved local edits and audience changes cannot become public via a scheduled sync", async () => {
  const { f, db, records, input, sync } = await fixture();
  try {
    await sync();
    const row = (await db.select().from(schema.issues))[0];
    if (!row) throw Error("missing task");
    await queueTaskFields(db, row, { type: "agent", id: input.actorId }, { title: "Unapproved" });
    const person = await addMember(db, input.orgId, "member");
    const fields = { title: "Private title", description: "Private content" };
    await updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: person.id }, input.orgId, row.id, fields);
    expect((await sync()).conflicts).toBe(1);
    await db.update(schema.issues).set({ restricted: true }).where(eq(schema.issues.id, row.id));
    expect((await sync()).skipped).toBe(1);
    expect(records).not.toContain("PublishIssue");
    expect(
      await db.select().from(schema.projectSyncEvents).where(eq(schema.projectSyncEvents.checkpoint, "queued")),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("local decisions use current content and a later unapproved edit invalidates the approved write", async () => {
  const { f, db, access, records, input, state, sync } = await fixture();
  try {
    await sync();
    const [row] = await db.select().from(schema.issues);
    if (!row) throw Error("missing row");
    const edit = (userId: string, description: string) =>
      updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId }, input.orgId, row.id, { description });
    await edit(input.actorId, "approved");
    const person = await addMember(db, input.orgId, "member");
    await edit(person.id, "requires review");
    expect((await sync()).conflicts).toBe(1);
    const [diff] = await listProjectConflicts(db, access, input);
    if (!diff) throw Error("missing diff");
    expect(diff.fields).toEqual([
      { field: "description", base: "Markdown", local: "requires review", remote: "Markdown" },
    ]);
    expect(records).not.toContain("PublishIssue");
    expect(
      await resolveProjectConflict(db, access, {
        ...input,
        delivery: diff.delivery,
        choices: { description: "local" },
      }),
    ).toEqual({ resolved: true });
    expect(state.body).toBe("requires review");
    expect((await sync()).published).toBe(0);
    expect(records.filter((op) => op === "PublishIssue")).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test("a parent imported later on the page links once and a cycle cannot reverse it", async () => {
  const { f, db, input, state, sync } = await fixture();
  try {
    state.hierarchy = true;
    expect((await sync()).created).toBe(2);
    expect((await sync()).created).toBe(0);
    const rows = await db.select().from(schema.issues).where(eq(schema.issues.projectId, input.projectId));
    const parent = rows.find((row) => row.title === "Parent");
    if (!parent) throw Error("missing parent");
    expect(rows.find((row) => row.title === issue.title)?.parentIssueId).toBe(parent.id);
    expect(parent.parentIssueId).toBeNull();
    await db.update(schema.issues).set({ restricted: true }).where(eq(schema.issues.id, parent.id));
    await db.update(schema.issues).set({ parentIssueId: null }).where(eq(schema.issues.projectId, input.projectId));
    await sync();
    expect((await db.select().from(schema.issues)).every((row) => row.parentIssueId === null)).toBe(true);
  } finally {
    await f.close();
  }
});

test("a webhook during reconciliation schedules one immediate follow-up", async () => {
  const { f, db, access, state, input, sync } = await fixture();
  try {
    await sync();
    state.onPage = async () => {
      await wakeProjectSync(db, input);
      await wakeProjectSync(db, input);
    };
    const run = () => runProjectSync(db, access, input);
    expect(await run()).toEqual({ completed: 1, failed: 0 });
    state.onPage = undefined;
    expect(await run()).toEqual({ completed: 1, failed: 0 });
    expect(await run()).toEqual({ completed: 0, failed: 0 });
  } finally {
    await f.close();
  }
});

test("pending work is visible even after 25 newer completed events", async () => {
  const { f, db, input, sync } = await fixture();
  try {
    await sync();
    await db.insert(schema.projectSyncEvents).values(
      Array.from({ length: 27 }, (_, i) => ({
        orgId: input.orgId,
        provider: "github",
        connectionId: input.installation,
        actorId: input.actorId,
        resourceId: issue.id,
        delivery: `event-${i}`,
        origin: i === 26 ? "private" : "local",
        checkpoint: i === 26 ? "private-sent" : i === 0 ? "queued" : "done",
        createdAt: new Date(i * 1000),
      })),
    );
    const status = await projectSyncStatus(db, input);
    expect(status?.activity).toHaveLength(25);
    expect(status?.activity.every((event) => event.checkpoint === "done")).toBe(true);
    expect(status?.pending).toBe(true);
  } finally {
    await f.close();
  }
});

test("reverting a queued edit settles it without publishing or assuming omitted fields agree", async () => {
  const { f, db, input, sync, records, state } = await fixture();
  try {
    await sync();
    const [task] = await db.select().from(schema.issues);
    if (!task) throw Error("missing task");
    const edit = (description: string) =>
      updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: input.actorId }, input.orgId, task.id, {
        description,
      });
    await edit("changed");
    await edit(task.description);
    state.status = "unknown";
    await sync();
    expect((await projectSyncStatus(db, input))?.pending).toBe(true);
    state.status = "2";
    expect(await sync()).toMatchObject({ updated: 0, published: 0, conflicts: 0 });
    expect((await projectSyncStatus(db, input))?.pending).toBe(false);
    expect(records).not.toContain("PublishIssue");
  } finally {
    await f.close();
  }
});

test("an edit with identical content during authorization cannot inherit an earlier approval", async () => {
  const { f, db, input, sync, records, provider } = await fixture();
  try {
    await sync();
    const [task] = await db.select().from(schema.issues);
    if (!task) throw Error("missing task");
    await updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: input.actorId }, input.orgId, task.id, {
      description: "changed",
    });
    const authorize = provider.authorize.bind(provider);
    let writes = 0;
    provider.authorize = async (ctx, op) => {
      if (op === "write" && ++writes === 2)
        await db
          .update(schema.issues)
          .set({ updatedAt: new Date(Date.now() + 10000) })
          .where(eq(schema.issues.id, task.id));
      return authorize(ctx, op);
    };
    await expect(sync()).rejects.toThrow("project.denied");
    expect(records).not.toContain("PublishIssue");
    expect(
      await db.select().from(schema.projectSyncEvents).where(eq(schema.projectSyncEvents.checkpoint, "sending")),
    ).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("manual sync and reconnect honor an outstanding provider backoff", async () => {
  const { f, db, input, sync, access } = await fixture();
  try {
    await sync();
    const configs = schema.projectIntegrations;
    await db
      .update(configs)
      .set({ failures: 1, nextSync: new Date(Date.now() + 600000) })
      .where(eq(configs.projectId, input.projectId));
    const request = () => setProjectSyncState(db, { ...input, action: "sync" });
    await expect(request()).rejects.toThrow("project.denied");
    await setProjectSyncState(db, { ...input, action: "pause" });
    await setProjectSyncState(db, { ...input, action: "resume" });
    await expect(request()).rejects.toThrow("project.denied");
    expect(await runProjectSync(db, access, input)).toEqual({ completed: 0, failed: 0 });
  } finally {
    await f.close();
  }
});

test("creation binds the manager, title, organization and explicit visibility; concurrent retries reserve once", async () => {
  const { f, db, access, input, records } = await fixture();
  try {
    const c = { ...input, title: "Local", visibility: "private", owner: "educup", confirm: true } as const;
    const member = await addMember(db, input.orgId, "member");
    for (const override of [{ owner: "another" }, { title: "Wrong" }, { actorId: member.id }, { installation: "77" }]) {
      await expect(createGitHubProject(db, access, { ...c, ...override })).rejects.toThrow("project.denied");
    }
    expect(records).toEqual([]);
    await Promise.all([createGitHubProject(db, access, c), createGitHubProject(db, access, c)]);
    expect(await createGitHubProject(db, access, c)).toEqual({ stage: "ready", id: "NEW", number: 44 });
    expect(records.filter((x) => x === "NewBoard")).toHaveLength(1);
    expect(records).not.toContain("PublishBoard");
    await expect(createGitHubProject(db, access, { ...c, visibility: "public" })).rejects.toThrow("project.denied");
  } finally {
    await f.close();
  }
});
test("unknown GitHub creation result never replays; a failed publication resumes the same board", async () => {
  for (const ambiguous of [true, false]) {
    const { f, db, access, input, state, records } = await fixture();
    try {
      const c = { ...input, title: "Local", visibility: "public", owner: "educup", confirm: true } as const;
      state.creationTimeout = ambiguous;
      state.publishTimeout = true;
      expect((await createGitHubProject(db, access, c)).stage).toBe(ambiguous ? "check" : "private");
      state.creationTimeout = false;
      state.publishTimeout = false;
      expect((await createGitHubProject(db, access, c)).stage).toBe(ambiguous ? "check" : "ready");
      expect(records.filter((x) => x === "NewBoard")).toHaveLength(1);
    } finally {
      await f.close();
    }
  }
});

test("public scan counts each issue once past page 40 and retains an imported issue after closure", async () => {
  const { scanProject, scopeCounter } = await import("../src/git/github-project-scope");
  const { f, db, input, ctx, access, state } = await fixture();
  try {
    const scope = { kind: "active" } as const;
    const counter = scopeCounter(scope);
    const provider = githubProjects(db, access, {
      number: 3,
      destinations: new Set(["R"]),
      active: async () => true,
      scope,
      count: counter.add,
    });
    state.large = true;
    await scanProject(
      (cursor) => provider.items(ctx, cursor),
      () => {},
    );
    expect(counter.result()).toEqual({ total: 1009, included: 1, excluded: 1008, past: 0 });
    state.large = false;
    state.issueState = "CLOSED";
    expect((await provider.items(ctx)).items).toHaveLength(0);
    state.issueState = "OPEN";
    const sync = () =>
      reconcileTitles(db, provider, ctx, {
        projectId: input.projectId,
        number: 3,
        mode: "inbound",
        destinations: ["R"],
        scope,
      });
    expect((await sync()).created).toBe(1);
    state.issueState = "CLOSED";
    expect((await provider.items(ctx)).items).toHaveLength(1);
    expect((await sync()).created).toBe(0);
  } finally {
    await f.close();
  }
}, 30000);

async function withRelations(test: (ctx: Awaited<ReturnType<typeof linkedFixture>>) => Promise<void>) {
  const fixture = await linkedFixture();
  try {
    await test(fixture);
  } finally {
    await fixture.f.close();
  }
}

async function linkedFixture() {
  const original = await fixture(false, true);
  const { db, input, f, sync, state } = original;
  try {
    state.hierarchy = true;
    const member = await addMember(db, input.orgId, "member", "other");
    const now = new Date();
    await db.insert(schema.accounts).values({
      id: Bun.randomUUIDv7(),
      userId: member.id,
      providerId: "github",
      accountId: "123",
      createdAt: now,
      updatedAt: now,
    });
    expect((await sync()).created).toBe(2);
    const rows = await db.select().from(schema.issues);
    const child = rows.find((row) => row.title === issue.title),
      parent = rows.find((row) => row.title === "Parent");
    if (!child || !parent) throw Error("unlinked");
    const edit = (patch: Parameters<typeof updateIssue>[4], userId = input.actorId) =>
      updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId }, input.orgId, child.id, patch);
    const person = { type: "person" as const, id: member.id };
    const current = async () => (await db.select().from(schema.issues).where(eq(schema.issues.id, child.id)))[0];
    const assigned = async () =>
      (await db.select().from(schema.issueAssignees).where(eq(schema.issueAssignees.issueId, child.id)))
        .map((a) => a.assigneeId)
        .sort();
    return { ...original, edit, person, child, parent, current, assigned };
  } catch (e) {
    await f.close();
    throw e;
  }
}

test("public relationships publish only the connector's verified assignment delta and retain external people", async () => {
  await withRelations(async ({ sync, state, edit, assigned, person, records, input }) => {
    expect(await assigned()).toEqual([person.id]);
    const local = { type: "person" as const, id: input.actorId };
    await edit({ assignees: [local] });
    expect((await sync()).published).toBe(1);
    expect(records).toContain("ProjectRemoveAssignees");
    expect(state.assigned).toBe(false);
    expect(state.outside).toBe(true);
    await edit({ assignees: [local, person] });
    expect((await sync()).published).toBe(1);
    expect(records).toContain("ProjectAddAssignees");
    expect(state.assigned).toBe(true);
    state.assigned = false;
    state.partialPeople = true;
    await sync();
    expect(await assigned()).toContain(person.id);
    state.partialPeople = false;
    expect((await sync()).updated).toBe(1);
    expect(await assigned()).toEqual([local.id]);
    state.assigned = true;
    expect((await sync()).updated).toBe(1);
    expect(await assigned()).toEqual([local.id, person.id].sort());
    expect(await sync()).toMatchObject({ updated: 0, published: 0, conflicts: 0 });
  });
});

test("public relationships require both parent cards, publish attach/detach and accept incoming changes", async () => {
  await withRelations(async ({ sync, state, edit, parent, current, records }) => {
    await edit({ parentIssueId: parent.id });
    expect((await sync()).published).toBe(1);
    expect(state.attached).toBe(true);
    expect(records).toContain("ProjectAddChild");
    await edit({ parentIssueId: null });
    expect((await sync()).published).toBe(1);
    expect(state.attached).toBe(false);
    expect(records).toContain("ProjectRemoveChild");
    state.attached = true;
    expect((await sync()).updated).toBe(1);
    expect((await current())?.parentIssueId).toBe(parent.id);
    state.attached = false;
    expect((await sync()).updated).toBe(1);
    expect((await current())?.parentIssueId).toBeNull();
    expect(await sync()).toMatchObject({ updated: 0, published: 0, conflicts: 0 });
  });
});

test("public relationships refuse private parents, incomplete people and stale approval", async () => {
  await withRelations(async ({ sync, state, edit, parent, records, person }) => {
    await edit({ assignees: [] }, person.id);
    expect((await sync()).conflicts).toBe(1);
    expect(records).not.toContain("ProjectRemoveAssignees");
    await edit({ assignees: [person], parentIssueId: parent.id });
    state.privateParent = true;
    await expect(sync()).rejects.toThrow("project.denied");
    expect(records).not.toContain("ProjectAddChild");
  });
});

test("public relationships reject a denied assignment before mutation and require a confirmed result", async () => {
  await withRelations(async ({ sync, state, edit, records, person }) => {
    await edit({ assignees: [] });
    await sync();
    await edit({ assignees: [person] });
    state.eligible = false;
    await expect(sync()).rejects.toThrow("project.denied");
    expect(records).not.toContain("ProjectAddAssignees");
  });
  await withRelations(async ({ sync, state, edit }) => {
    await edit({ assignees: [] });
    state.confirm = false;
    await expect(sync()).rejects.toThrow("project.unconfirmed");
  });
});

test("public relationships never expose local-only parents, even during unrelated edits", async () => {
  await withRelations(async ({ db, sync, input, child, state, current, records, edit, person }) => {
    const taskId = Bun.randomUUIDv7();
    await db.insert(schema.issues).values({
      orgId: input.orgId,
      projectId: input.projectId,
      id: taskId,
      title: "Local",
      number: 77,
      createdById: person.id,
      createdByType: "person",
    });
    await edit({ parentIssueId: taskId });
    state.attached = true;
    state.body = "Incoming change";
    expect(await sync()).toMatchObject({ updated: 1, published: 0, conflicts: 0 });
    expect(await current()).toMatchObject({ id: child.id, parentIssueId: taskId, description: state.body });
    expect(records).not.toContain("ProjectParent");
    await edit({ description: "Outgoing change" });
    expect((await sync()).published).toBe(1);
    expect(state.body).toBe("Outgoing change");
    expect(state.attached).toBe(true);
  });
});

test("public relationships require a live snapshot for approval, verified names and a matching actor", async () => {
  await withRelations(async ({ db, sync, input, access, edit, person, records, assigned }) => {
    await edit({ assignees: [] }, person.id);
    await sync();
    const [conflict] = await listProjectConflicts(db, access, input);
    if (!conflict) throw new Error("missing conflict");
    const [field] = conflict.fields;
    expect(field?.field).toBe("assigneeIds");
    expect(field?.local).toBeNull();
    expect(field?.remote).toBeTruthy();
    expect(field?.remote).not.toContain("123");
    await edit({ description: "newer edit" });
    await expect(
      resolveProjectConflict(db, access, { ...input, delivery: conflict.delivery, choices: { assigneeIds: "remote" } }),
    ).rejects.toThrow("project.stale");
    expect(await assigned()).toEqual([]);
    await sync();
    const [current] = await listProjectConflicts(db, access, input);
    if (!current) throw new Error("missing refreshed conflict");
    await resolveProjectConflict(db, access, {
      ...input,
      delivery: current.delivery,
      choices: { assigneeIds: "remote" },
    });
    expect(await assigned()).toEqual([person.id]);
    expect(records).not.toContain("ProjectRemoveAssignees");
  });
});

test("public relationships do not publish a locked issue or a partial page, and both directions need two-way mode", async () => {
  await withRelations(async ({ db, sync, ctx, input, provider, state, edit, records }) => {
    await expect(
      reconcileTitles(db, provider, ctx, {
        projectId: input.projectId,
        mode: "inbound",
        destinations: ["R"],
        number: 3,
        mappings: { parent: "both" },
      }),
    ).rejects.toThrow("project.denied");
    await edit({ assignees: [] });
    state.partialPeople = true;
    expect((await sync()).published).toBe(0);
    state.partialPeople = false;
    state.writable = false;
    await expect(sync()).rejects.toThrow("project.denied");
    expect(records).not.toContain("ProjectRemoveAssignees");
  });
});

test("public relationships retain an immediate detach after a parent imported later on the same page", async () => {
  const { db, f, input, sync, state } = await fixture(false, true);
  try {
    state.hierarchy = state.attached = true;
    expect((await sync()).created).toBe(2);
    const child = (await db.select().from(schema.issues)).find((task) => task.title === issue.title);
    if (!child?.parentIssueId) throw Error("unlinked");
    await updateIssue({ db, pubsub: f.pubsub }, { type: "person", userId: input.actorId }, input.orgId, child.id, {
      parentIssueId: null,
    });
    expect((await sync()).published).toBe(1);
    expect(state.attached).toBe(false);
  } finally {
    await f.close();
  }
});
