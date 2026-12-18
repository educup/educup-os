import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { schema } from "@agenteschat/db";
import { matchesPrivateChange, privateMutation } from "../src/git/github-private-changes";
import { projectQueries } from "../src/git/github-project-read-queries";
import { privateProjectDetails, privateProjectView, projectPageQuery } from "../src/git/github-projects";
import { setup } from "./fixtures";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const app = () => ({
  appId: "12",
  clientId: "app",
  privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
});
const page = <T>(...nodes: T[]) => ({ nodes, pageInfo: { hasNextPage: false } });
const repo = { id: "repo", nameWithOwner: "team/repo", visibility: "PRIVATE", isArchived: false };
const project = { id: "P", public: false };
const issue = {
  __typename: "Issue",
  id: "I",
  title: "One",
  repository: repo,
  url: "https://github.com/team/repo/issues/1",
  locked: false,
  viewerCanUpdate: true,
};
const label = { id: "L", name: "ready" };
const user = { id: "U", login: "test" };
const item = { id: "item", content: issue };
const details = () => ({
  organization: {
    projectV2: {
      ...project,
      fields: page(
        { id: "status", name: "Status", dataType: "SINGLE_SELECT", options: [label] },
        { id: "number", name: "Points", dataType: "NUMBER" },
        { id: "due", name: "Due", dataType: "DATE" },
        { id: "note", name: "Note", dataType: "TEXT" },
        { id: "title", name: "Title", dataType: "TITLE" },
      ),
    },
  },
  repository: { ...repo, labels: page(label), assignableUsers: page(user) },
  item: {
    ...item,
    project: { ...project },
    isArchived: false,
    fieldValues: {
      nodes: [
        { field: { id: "status" }, optionId: "L" },
        { field: { id: "number" }, number: 0 },
        { field: { id: "note" }, text: "" },
      ],
      pageInfo: { hasNextPage: false },
    },
    content: {
      ...issue,
      body: "Private",
      updatedAt: "2026-01-01T00:00:00Z",
      labels: page(label),
      assignees: page(user),
      comments: {
        nodes: [
          { id: "C", author: user, body: "ok", createdAt: "2026-01-01T00:00:00Z", url: `${issue.url}#issuecomment-1` },
        ],
        pageInfo: { hasPreviousPage: true },
      },
    },
  },
});
test("private details bind both principals to one item, project and repository, even after selection", async () => {
  const f = await setup();
  try {
    const { db, owner, org } = f;
    await db.insert(schema.githubAppInstallations).values({
      orgId: org.id,
      installationId: 11,
      accountLogin: "team",
      accountType: "Organization",
      createdByUserId: owner.id,
    });
    const input = {
      actorId: owner.id,
      orgId: org.id,
      installation: "11",
      number: 3,
      remoteProject: project.id,
      issueId: issue.id,
      url: issue.url,
    };
    const shared = details(),
      personal = details();
    const listing = { organization: { projectV2: { ...project, items: page(item) } } };
    const empty = { ...repo, id: "empty", nameWithOwner: "team/empty" };
    const forbidden = { ...repo, id: "forbidden", nameWithOwner: "team/forbidden" };
    const installed = [repo, empty, forbidden].map((r) => ({
      owner: { login: "team" },
      node_id: r.id,
      full_name: r.nameWithOwner,
      visibility: "private",
      archived: false,
      has_issues: true,
    }));
    const http = {
      apiUrl: "https://api.github.test",
      fetch: Object.assign(
        async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const path = String(url);
          if (path.endsWith("/access_tokens"))
            return Response.json({ token: "team", expires_at: new Date(Date.now() + 3600000).toISOString() });
          if (path.includes("/installation/repositories?"))
            return Response.json({ total_count: installed.length, repositories: installed });
          const { query } = JSON.parse(String(init?.body));
          if (query === projectPageQuery) return Response.json({ data: listing });
          if (query === projectQueries.PrivateDetails) return Response.json({ data: shared });
          throw Error("unexpected call");
        },
        { preconnect: fetch.preconnect },
      ),
    };
    let selected = true;
    const read = async <T>(query: string, variables: Record<string, unknown>): Promise<T> => {
      if (query === projectPageQuery) return listing as T;
      if (query === projectQueries.PrivateRepositories)
        return { nodes: [...(selected ? [repo] : []), empty, { ...repo, id: "outside" }] } as T;
      expect(query).toBe(projectQueries.PrivateDetails);
      expect(variables).toEqual({ number: 3, repositoryId: "repo", itemId: "item" });
      return personal as T;
    };
    const view = () => privateProjectView(db, { app, http }, read, input);
    const detail = () => privateProjectDetails(db, { app, http }, read, input);
    expect((await view()).destinations).toEqual([
      { id: "repo", name: "team/repo" },
      { id: "empty", name: "team/empty" },
    ]);
    const data = await detail();
    expect(data).toMatchObject({
      editable: true,
      body: "Private",
      itemId: "item",
      repositoryId: "repo",
      labels: [label],
      assignees: [user],
      availableLabels: [label],
      assignableUsers: [user],
      hasOlderComments: true,
    });
    expect(data.comments[0]?.author).toBe("test");
    expect(data.fields.map((f) => f.value)).toEqual(["L", 0, null, ""]);
    const cleared = { kind: "field" as const, fieldId: "due", before: "2027-01-01", value: null };
    expect(matchesPrivateChange(data, data, cleared)).toBeTrue();
    expect(matchesPrivateChange({ ...data, fields: [] }, data, cleared)).toBeFalse();
    expect(matchesPrivateChange(data, data, { ...cleared, fieldId: "number" })).toBeFalse();
    expect(matchesPrivateChange(data, data, { kind: "body", before: "old", value: "Private" })).toBeTrue();
    expect(matchesPrivateChange(data, data, { kind: "comment", value: "Private" })).toBeFalse();
    const field = (fieldId: string, before: string | number | null, value: string | number | null) =>
      privateMutation("P", data, { kind: "field", fieldId, before, value });
    expect(field("number", 0, 1).input).toEqual({
      projectId: "P",
      itemId: "item",
      fieldId: "number",
      value: { number: 1 },
    });
    expect(field("note", "", "hello").input).toMatchObject({ value: { text: "hello" } });
    expect(field("due", null, "2028-02-29").input).toMatchObject({ value: { date: "2028-02-29" } });
    expect(field("status", "L", null).query).toContain("clearProjectV2ItemFieldValue");
    expect(() => field("number", 1, 2)).toThrow();
    expect(() => field("due", null, "2027-02-29")).toThrow();
    expect(() => field("status", "L", "other")).toThrow();
    expect(() => field("title", null, "bad")).toThrow();
    for (const kind of ["labels", "assignees"] as const) {
      const before = data[kind].map((x) => x.id);
      const clear = { kind, before, value: [] };
      expect(matchesPrivateChange(data, data, clear)).toBeFalse();
      expect(matchesPrivateChange({ ...data, [kind]: [] }, data, clear)).toBeTrue();
      expect(matchesPrivateChange({ ...data, [kind]: [], editable: false }, data, clear)).toBeFalse();
      expect(matchesPrivateChange({ ...data, [kind]: [], itemId: "other" }, data, clear)).toBeFalse();
      const remove = privateMutation("P", data, { kind, before, value: [] });
      expect(remove.input).toEqual(
        kind === "labels" ? { id: issue.id, labelIds: [] } : { id: issue.id, assigneeIds: [] },
      );
      expect(() => privateMutation("P", data, { kind, before, value: ["other"] })).toThrow();
      expect(() => privateMutation("P", data, { kind, before: [], value: before })).toThrow();
      expect(() => privateMutation("P", { ...data, editable: false }, { kind, before, value: [] })).toThrow();
    }
    personal.item.content.viewerCanUpdate = false;
    expect((await detail()).editable).toBe(false);
    personal.item.content.labels.pageInfo.hasNextPage = true;
    await expect(detail()).rejects.toThrow("project.cursor");
    personal.item.content.labels.pageInfo.hasNextPage = false;
    shared.item.content.body = "changed";
    await expect(detail()).rejects.toThrow("project.stale");
    shared.item.content.body = "Private";
    shared.item.project.id = "elsewhere";
    await expect(detail()).rejects.toThrow("project.denied");
    shared.item.project.id = "P";
    personal.repository.visibility = "PUBLIC";
    await expect(detail()).rejects.toThrow("project.denied");
    personal.repository.visibility = "PRIVATE";
    selected = false;
    await expect(detail()).rejects.toThrow("project.denied");
    expect((await view()).destinations).toEqual([{ id: "empty", name: "team/empty" }]);
    expect(await db.select().from(schema.issues)).toHaveLength(0);
  } finally {
    await f.close();
  }
});
