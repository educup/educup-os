import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  authorizeGitHubPreview,
  beginGitHubPreview,
  changeGitHubPreviews,
  githubPreviewStatus,
  privateGitHubPreview,
  privateProjectReader,
  revokeGitHubPreview,
} from "../src/git/github-preview-grants";
import { projectQueries } from "../src/git/github-project-read-queries";
import { projectPageQuery } from "../src/git/github-projects";
import { setup } from "./fixtures";

test("reader consent is bound to verified identity, workspace, installation, selected repository and object", async () => {
  const f = await setup();
  try {
    const {
      db,
      keyWrapper: wrapper,
      owner: { id: user },
      org: { id: org },
    } = f;
    const url = "https://github.com/sample/demo/issues/5";
    const account = {
      id: crypto.randomUUID(),
      providerId: "github",
      userId: user,
      accountId: "42",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await db.insert(schema.accounts).values(account);
    await db
      .insert(schema.githubAppInstallations)
      .values({ orgId: org, installationId: 11, accountLogin: "sample", accountType: "Organization" });
    let selected = true,
      who = 42,
      deny = false,
      revoke = false,
      calls = 0;
    let rotations = 0;
    const http = {
      clientSecret: "fixture",
      apiUrl: "https://example.com",
      fetch: Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const path = String(input);
          if (path.endsWith("/login/oauth/access_token")) {
            const refresh = String(init?.body).includes("grant_type=refresh_token");
            if (refresh) rotations++;
            return Response.json({
              access_token: refresh ? "new-fixture" : "fixture",
              expires_in: refresh ? 28800 : 10,
              refresh_token: refresh ? "rotated" : "initial",
              refresh_token_expires_in: 15552000,
            });
          }
          expect(new Headers(init?.headers).get("authorization")?.endsWith("fixture")).toBe(true);
          if (path.endsWith("/user")) return Response.json({ id: who, login: "sample-user" });
          if (path.includes("/user/installations/11/repositories?"))
            return Response.json({ repositories: selected ? [{ full_name: "sample/demo", private: true }] : [] });
          expect(path).toBe("https://example.com/repos/sample/demo/issues/5");
          calls++;
          if (revoke) await revokeGitHubPreview(db, org, user);
          return deny ? new Response(null, { status: 403 }) : Response.json({ title: "Synthetic issue" });
        },
        { preconnect: fetch.preconnect },
      ),
    };
    const consent = async (nonce?: string) =>
      authorizeGitHubPreview(
        { db, wrapper, http },
        { clientId: "app", clientSecret: "fixture" },
        org,
        user,
        "fixture",
        nonce ?? (await beginGitHubPreview(db, org, user)) ?? "",
      );
    const read = (actor = user, tenant = org) => privateGitHubPreview(db, wrapper, http, "app", tenant, actor, url);
    expect(await read()).toBeNull();
    who = 99;
    expect(await consent()).toBe(false);
    who = 42;
    const attempt = await beginGitHubPreview(db, org, user);
    expect(attempt).toBeTruthy();
    expect(await consent(attempt ?? "")).toBe(true);
    expect(await consent(attempt ?? "")).toBe(false);
    const status = () => githubPreviewStatus(db, org, user, "app");
    expect((await status()).expiresAt).not.toBeNull();
    expect(await read("other")).toBeNull();
    expect(await read(user, crypto.randomUUID())).toBeNull();
    expect((await Promise.all([read(), read()])).map((card) => card?.title)).toEqual([
      "Synthetic issue",
      "Synthetic issue",
    ]);
    selected = false;
    expect(await read()).toBeNull();
    expect(calls).toBe(1);
    selected = true;
    deny = true;
    expect(await read()).toBeNull();
    expect(calls).toBe(2);
    deny = false;
    revoke = true;
    expect(await Promise.all([read(), read()])).toEqual([null, null]);
    expect(await read()).toBeNull();
    expect(calls).toBe(3);
    expect(await consent()).toBe(true);
    await changeGitHubPreviews(db, org, user, { mode: "off" });
    expect(await read()).toBeNull();
    await changeGitHubPreviews(db, org, user, { mode: "compact" });
    expect((await status()).mode).toBe("compact");
    expect((await status()).expiresAt).not.toBeNull();
    await changeGitHubPreviews(db, org, user, { privateEnabled: false });
    expect(await beginGitHubPreview(db, org, user)).toBeNull();
    await changeGitHubPreviews(db, org, user, { privateEnabled: true });
    expect((await status()).expiresAt).toBeNull();
    const cancelled = await beginGitHubPreview(db, org, user);
    await revokeGitHubPreview(db, org, user);
    expect(await consent(cancelled ?? "")).toBe(false);
    expect(await consent()).toBe(true);
    expect(Date.parse((await status()).expiresAt ?? "") - Date.now()).toBeLessThanOrEqual(3600000);
    revoke = false;
    expect(await consent((await beginGitHubPreview(db, org, user, true)) ?? "")).toBe(true);
    expect(Date.parse((await status()).expiresAt ?? "") - Date.now()).toBeGreaterThan(86400000);
    expect((await Promise.all([read(), read()])).every((x) => x?.title === "Synthetic issue")).toBe(true);
    expect((await read())?.title).toBe("Synthetic issue");
    expect(rotations).toBe(1);
    const beforeDelete = calls;
    await db.delete(schema.accounts).where(eq(schema.accounts.id, account.id));
    expect(await read()).toBeNull();
    expect(calls).toBe(beforeDelete);
  } finally {
    await f.close();
  }
});

test("the private pilot reads only allowlisted queries with an active reader grant for the selected installation", async () => {
  const f = await setup();
  try {
    const {
      db,
      keyWrapper: wrapper,
      owner: { id: user },
      org: { id: org },
    } = f;
    await db.insert(schema.accounts).values({
      id: crypto.randomUUID(),
      accountId: "42",
      providerId: "github",
      userId: user,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.insert(schema.githubAppInstallations).values([
      { orgId: org, installationId: 11, accountLogin: "OrgExample", accountType: "Organization" },
      { orgId: org, installationId: 12, accountLogin: "elsewhere", accountType: "User" },
    ]);
    let reads = 0,
      revoked = false;
    const http = {
      apiUrl: "https://example.com",
      fetch: Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          const path = String(input);
          if (path.endsWith("/login/oauth/access_token")) return Response.json({ access_token: "reader" });
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer reader");
          if (path.endsWith("/user")) return Response.json({ id: 42, login: "example" });
          if (path.includes("/user/installations/11/repositories?"))
            return Response.json({
              repositories: [
                { node_id: "selected", owner: { login: "OrgExample" } },
                { node_id: "transferred", owner: { login: "elsewhere" } },
              ],
            });
          if (path.endsWith("/graphql")) {
            reads++;
            const { query, variables } = JSON.parse(String(init?.body));
            expect(variables.owner).toBe("OrgExample");
            if (revoked) await revokeGitHubPreview(db, org, user);
            if (query === projectQueries.PrivateRepositories) {
              expect(variables.ids).toEqual(["selected"]);
              return Response.json({ data: { nodes: [{ id: "selected" }, null, { id: "another" }] } });
            }
            expect(variables.description).toBe(false);
            return Response.json({
              data: {
                organization: {
                  projectV2: {
                    items: {
                      nodes: ["selected", "another"].map((id) => ({
                        content: { __typename: "Issue", repository: { id }, title: "sensitive " + id },
                      })),
                    },
                  },
                },
              },
            });
          }
          throw Error("unexpected request");
        },
        { preconnect: fetch.preconnect },
      ),
    };
    const read = (id: string) => privateProjectReader(db, wrapper, http, "app", org, user, id);
    const repositories = () =>
      read("11")(projectQueries.PrivateRepositories, { ids: ["selected", "another", "transferred"], owner: "other" });
    await expect(repositories()).rejects.toThrow("project.denied");
    const nonce = await beginGitHubPreview(db, org, user);
    expect(
      await authorizeGitHubPreview(
        { db, wrapper, http },
        { clientId: "app", clientSecret: "secret" },
        org,
        user,
        "code",
        nonce ?? "",
      ),
    ).toBeTrue();
    await expect(read("11")("mutation Projects{bad}", {})).rejects.toThrow("project.denied");
    await expect(read("12")(projectQueries.Projects, {})).rejects.toThrow("project.denied");
    expect(reads).toBe(0);
    await expect(
      privateProjectReader(db, wrapper, http, "app", crypto.randomUUID(), user, "11")(projectQueries.Projects, {}),
    ).rejects.toThrow("project.denied");
    await changeGitHubPreviews(db, org, user, { mode: "off", enabled: false });

    expect(await repositories()).toEqual({ nodes: [{ id: "selected" }] });
    const result = await read("11")(projectPageQuery, { number: 1, description: true });
    expect(JSON.stringify(result)).toContain("sensitive selected");
    expect(JSON.stringify(result)).not.toContain("sensitive another");
    revoked = true;
    await expect(repositories()).rejects.toThrow("project.denied");
    await expect(repositories()).rejects.toThrow("project.denied");
    expect(reads).toBe(3);
  } finally {
    await f.close();
  }
});
