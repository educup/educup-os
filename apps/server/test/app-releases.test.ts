import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, seedOrg, signUp } from "./harness";

test("local queue, Git history, stale base, reconnect and exact rollback", async () => {
  const s = await createTestServer({ env: { WORKSPACE_APPS: "true", ALLOW_SIGNUP: "true" } });
  const root = await mkdtemp(join(tmpdir(), "test-release-"));
  try {
    const owner = browser(s);
    await signUp(owner, "owner@example.com");
    const { orgId } = await seedOrg(owner);
    const projectId = crypto.randomUUID();
    const run = (action: string, args: Record<string, unknown> = {}) =>
      owner(`/api/app/organizations/${orgId}/apps/projects`, { json: { projectId, action, ...args } });
    const ok = async (action: string, args: Record<string, unknown> = {}) => {
      const response = await run(action, args);
      expect(response.status).toBe(200);
      return (await response.json()) as {
        archive: string;
        bundle: string;
        releases: { commit: string; state: string }[];
      };
    };
    await ok("create", { template: "website", name: "Calendar" });
    await ok("queue", { expected: 0, base: 0 });
    await ok("save", { expected: 0, content: "<script>hello</script>" });
    await ok("queue", { expected: 1, base: 0 });
    expect((await run("publish", { sequence: 2, base: 0 })).status).toBe(409);
    expect((await ok("open")).releases).toHaveLength(2);
    const races = await Promise.all([
      run("publish", { sequence: 1, base: 0 }),
      run("publish", { sequence: 1, base: 0 }),
    ]);
    expect(races.map((r) => r.status).sort()).toEqual([200, 409]);
    const first = await ok("download", { sequence: 1, base: 1 });
    expect((await ok("publish", { sequence: 2, base: 1 })).releases[1]?.state).toBe("conflict");
    await ok("queue", { expected: 1, base: 1 });
    await ok("publish", { sequence: 3, base: 1 });
    const second = await ok("download", { sequence: 3, base: 3 });
    await writeFile(join(root, "local.bundle"), Buffer.from(second.bundle, "base64"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("clone", "local.bundle", "repo");
    expect(git("-C", "repo", "rev-parse", "HEAD^")).toBe(first.releases[0]?.commit ?? "");
    expect(git("-C", "repo", "rev-parse", "HEAD")).toBe(second.releases[2]?.commit ?? "");
    expect(await readFile(join(root, "repo", "index.html"), "utf8")).toContain("&lt;script&gt;");
    await ok("rollback", { sequence: 1, base: 3 });
    expect((await ok("download", { sequence: 4, base: 4 })).archive).toBe(first.archive);
    expect((await run("rollback", { sequence: 1, base: 3 })).status).toBe(409);
    expect((await ok("open")).releases).toHaveLength(4);
    const other = browser(s);
    await signUp(other, "other@example.com");
    const workspace = await seedOrg(other);
    expect(
      (
        await other(`/api/app/organizations/${workspace.orgId}/apps/projects`, {
          json: { action: "download", projectId, sequence: 4, base: 4 },
        })
      ).status,
    ).toBe(404);
    await ok("queue", { expected: 1, base: 4 });
    await s.db.update(schema.appReleases).set({ archive: "corrupt" }).where(eq(schema.appReleases.sequence, 5));
    expect((await run("publish", { sequence: 5, base: 4 })).ok).toBe(false);
    await ok("cancel", { sequence: 5, base: 4 });
    expect((await ok("download", { sequence: 4, base: 4 })).archive).toBe(first.archive);
  } finally {
    await rm(root, { recursive: true, force: true });
    await s.close();
  }
}, 30000);
