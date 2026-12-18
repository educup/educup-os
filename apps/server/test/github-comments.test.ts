import { expect, test } from "bun:test";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp } from "./harness";

test("a confirmed public issue comment is posted once, attributed once and never sourced from internal text", async () => {
  const url = "https://github.com/acme/demo/issues/5";
  const comment = {
    id: "comment",
    url: url + "#issuecomment-15",
    author: { login: "app" },
    body: "Release ready",
    createdAt: new Date().toISOString(),
  };
  const writes: string[] = [];
  let privateRepo = false,
    lost = false;
  const http = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).endsWith("/app/installations/7/access_tokens")) return Response.json({ token: "installation" });
      const { query, variables } = JSON.parse(String(init?.body));
      if (query.includes("query ExternalComments")) {
        return Response.json({
          data: {
            node: {
              project: { id: "project", public: true },
              content: {
                id: "issue",
                url,
                locked: false,
                repository: {
                  id: "repository",
                  visibility: privateRepo ? "PRIVATE" : "PUBLIC",
                  isArchived: false,
                  owner: { login: "acme" },
                },
                comments: { nodes: writes.length ? [comment, comment] : [] },
              },
            },
          },
        });
      }
      if (query.includes("mutation PublishComment")) {
        writes.push(variables.input.body);
        if (lost) throw Error("interrupted");
        return Response.json({ data: { addComment: { commentEdge: { node: comment } } } });
      }
      throw Error("unexpected request");
    },
    { preconnect: fetch.preconnect },
  );
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs1", format: "pem" })
    .toString();
  const t = await createTestServer({
    http,
    env: {
      ALLOW_SIGNUP: "true",
      GITHUB_APP_ID: "789",
      GITHUB_APP_PRIVATE_KEY: Buffer.from(key).toString("base64"),
      GITHUB_APP_SLUG: "example",
      GITHUB_APP_WEBHOOK_SECRET: "hook-secret",
      GITHUB_APP_CLIENT_ID: "client",
      GITHUB_APP_CLIENT_SECRET: "secret",
    },
  });
  try {
    const owner = browser(t);
    const {
      user: { id: actorId },
    } = (await (await signUp(owner, "owner@example.com")).json()) as { user: { id: string } };
    const { orgId } = await seedOrg(owner);
    const member = await joinByInvitation(t, owner, orgId, "member@example.com");
    const taskId = Bun.randomUUIDv7(),
      projectId = Bun.randomUUIDv7();
    const { db } = t;
    const scope = { orgId, provider: "github", connectionId: "7" };
    await db
      .insert(schema.githubAppInstallations)
      .values({ orgId, installationId: 7, accountLogin: "acme", accountType: "Organization" });
    await db.insert(schema.issueProjects).values({ orgId, id: projectId, name: "Example" });
    await db.insert(schema.issues).values({
      orgId,
      id: taskId,
      projectId,
      number: 900,
      title: "Internal task",
      description: "Do not publish",
      githubUrl: url,
      createdByType: "person",
      createdById: actorId,
    });
    const path = `/api/app/organizations/${orgId}/issues/${taskId}/github-comments`;
    const read = async () => (await owner(path)).json();
    expect(await read()).toEqual({ url: null, comments: [] });
    await db.insert(schema.projectIntegrations).values({
      ...scope,
      projectId,
      remoteProject: "project",
      mode: "two-way",
      state: "active",
      settings: { actorId, destinations: ["repository"] },
    });
    await db
      .insert(schema.taskExternalLinks)
      .values({ ...scope, taskId, resourceId: "issue", destination: "repository", base: {}, revision: "1" });
    await db
      .insert(schema.projectItemLinks)
      .values({ ...scope, remoteProject: "project", itemId: "item", resourceId: "issue", fields: {} });
    expect(await read()).toEqual({ url, comments: [] });
    expect(await (await member(path)).json()).toEqual({ url: null, comments: [] });
    const draft = { url, body: comment.body, requestId: crypto.randomUUID() };
    const post = (json: typeof draft) => owner(path, { method: "POST", json });
    expect((await post({ ...draft, url: url + "0" })).status).toBe(409);
    expect((await post(draft)).status).toBe(200);
    expect((await post(draft)).status).toBe(200);
    expect(writes).toEqual([comment.body]);
    const body = JSON.stringify({
      installation: { id: 7 },
      action: "created",
      repository: { node_id: "repository", private: false },
      issue: { node_id: "issue" },
      comment: { id: 15, body: "must not be stored" },
    });
    const deliver = () =>
      t.app.request("/api/github-app/webhook", {
        method: "POST",
        headers: {
          "x-hub-signature-256": "sha256=" + createHmac("sha256", "hook-secret").update(body).digest("hex"),
          "x-github-delivery": "test-1",
          "x-github-event": "issue_comment",
        },
        body,
      });
    expect((await deliver()).status).toBe(202);
    expect((await deliver()).status).toBe(202);
    const events = await db.select().from(schema.projectSyncEvents).where(eq(schema.projectSyncEvents.orgId, orgId));
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain("must not be stored");
    expect(await read()).toEqual({ url, comments: [{ ...comment, author: "app" }] });
    lost = true;
    const second = { ...draft, requestId: crypto.randomUUID(), body: "Second" };
    expect((await post(second)).status).toBe(409);
    expect((await post(second)).status).toBe(409);
    expect(writes).toEqual([comment.body, "Second"]);
    privateRepo = true;
    expect(await read()).toEqual({ url: null, comments: [] });
    privateRepo = false;
    await db.update(schema.issues).set({ restricted: true }).where(eq(schema.issues.id, taskId));
    expect(await read()).toEqual({ url: null, comments: [] });
  } finally {
    await t.close();
  }
});
