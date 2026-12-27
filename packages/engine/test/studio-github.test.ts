import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { z } from "zod";
import { access, type Files } from "../src/studio/access";
import { context, savePolicy } from "../src/studio/catalog";
import { portableHistory } from "../src/studio/gitbundle";
import { type GitHubTransport, githubProvider, mergeApproved, seedRepository } from "../src/studio/github";
import { noProviders, type Providers, type RepoRef } from "../src/studio/providers";
import {
  checkoutContribution,
  importProject,
  inspectSourceRepo,
  linkSource,
  sourceBranches,
} from "../src/studio/repositories";
import { fingerprint, snapshot } from "../src/studio/source";
import { projectFixture } from "./studio-fixture";

const hash = (i: number) => i.toString(16).padStart(40, "0");
const git: RepoRef = {
  repository: "company/project",
  installationId: "5",
  branch: "main",
  repoId: "91",
  gitSha: hash(1),
};
const target = { repository: git.repository, branch: git.branch, installationId: git.installationId };
const policy = {
  expected: 0,
  membersCreate: true,
  appLimit: 50,
  budgetCents: 0,
  review: true,
  automatic: false,
  installationId: "5",
  repositoryOwner: "company",
  region: "auto",
};
const files = { "README.md": "a", "web/index.html": "<!doctype html><title>one</title>" };

function gitHost() {
  const writes: string[] = [];
  let next = 10,
    enabled = true,
    merged = false,
    stopped = false,
    ready = false,
    privateRepo = true;
  const refs = new Map<string, string>();
  const blobs = new Map<string, string>();
  const trees = new Map<string, Record<string, string>>();
  const commits = new Map<
    string,
    { message: string; parents: { sha: string }[]; tree: { sha: string }; sha: string }
  >();
  const commit = (tree: string, message: string, parents: string[]) => {
    const sha = hash(++next);
    commits.set(sha, { message, sha, tree: { sha: tree }, parents: parents.map((sha) => ({ sha })) });
    return sha;
  };
  const store = (source: Files) => {
    const tree = hash(++next);
    const entries: Files = {};
    for (const [k, value] of Object.entries(source)) {
      const blob = hash(++next);
      blobs.set(blob, value);
      entries[k] = blob;
    }
    trees.set(tree, entries);
    return tree;
  };
  let pr:
    | {
        head: { repo: { id: number }; ref: string; sha: string };
        base: { ref: string };
        number: number;
        state: string;
        merged_at: string | null;
      }
    | undefined;
  const api: GitHubTransport = async <S extends z.ZodType>(
    url: string,
    schema: S,
    opts: Parameters<GitHubTransport>[2] = {},
  ) => {
    const path = url.split("/repos/company/project")[1] ?? "";
    const body = opts.body as Record<string, string>;
    const send = (data: unknown): z.output<S> => schema.parse(data);
    if (opts.method && opts.method !== "GET") {
      if (!opts.guard) throw new Error("unguarded");
      await opts.guard();
      writes.push(opts.method + " " + path);
    }
    if (path === "")
      return send({
        id: 91,
        full_name: "company/project",
        default_branch: "main",
        private: privateRepo,
        archived: false,
        size: refs.size,
        description: "proof",
      });
    if (path === "/actions/permissions") {
      if (opts.method === "PUT") {
        enabled = false;
        return null;
      }
      return send({ enabled });
    }
    if (path.startsWith("/git/ref/heads/")) {
      const sha = refs.get(path.slice(15));
      if (!sha && opts.missing) return null;
      return send({ object: { sha } });
    }
    if (path === "/contents/README.md") {
      expect(enabled).toBe(false);
      const sha = commit(
        store({ "README.md": Buffer.from(body.content ?? "", "base64").toString() }),
        body.message ?? "",
        [],
      );
      refs.set("main", sha);
      return send({ commit: { sha } });
    }
    if (path.startsWith("/git/commits/")) return send(commits.get(path.slice(13)));
    if (path.startsWith("/git/trees/")) {
      const tree = trees.get(path.slice(11).split("?")[0] ?? "");
      return send({
        truncated: false,
        tree: Object.entries(tree ?? {}).map(([path, sha]) => ({
          path,
          mode: "100644",
          type: "blob",
          size: blobs.get(sha)?.length,
          sha,
        })),
      });
    }
    if (path.startsWith("/git/blobs/")) {
      const sha = path.slice(11);
      return send({ encoding: "base64", sha, content: Buffer.from(blobs.get(sha) ?? "").toString("base64") });
    }
    if (path === "/git/trees") {
      const tree = { ...trees.get(body.base_tree ?? "") };
      for (const entry of body.tree as unknown as { path: string; content?: string }[]) {
        if (entry.content === undefined) delete tree[entry.path];
        else {
          const b = hash(++next);
          blobs.set(b, entry.content);
          tree[entry.path] = b;
        }
      }
      const id = hash(++next);
      trees.set(id, tree);
      return send({ sha: id });
    }
    if (path === "/git/commits")
      return send({ sha: commit(body.tree ?? "", body.message ?? "", body.parents as unknown as string[]) });
    if (path === "/git/refs/heads/main" || path === "/git/refs") {
      if (path.endsWith("main")) expect(body.force as unknown).toBe(false);
      const ref = body.ref?.slice(11) ?? "main",
        sha = body.sha ?? "";
      refs.set(ref, sha);
      if (stopped) throw new Error("response lost");
      return send({ object: { sha } });
    }
    if (path.startsWith("/pulls?")) return send(pr ? [pr] : []);
    if (path === "/pulls") {
      const ref = body.head ?? "";
      pr = {
        head: { repo: { id: 91 }, ref, sha: refs.get(ref) ?? "" },
        base: { ref: "main" },
        number: 1,
        state: "open",
        merged_at: null,
      };
      return send(pr);
    }
    if (path === "/pulls/1") return send({ ...pr, mergeable: true, mergeable_state: ready ? "clean" : "blocked" });
    if (path === "/pulls/1/merge" && pr) {
      expect(body.sha).toBe(pr.head.sha);
      expect(ready).toBe(true);
      const sha = commit(commits.get(pr.head.sha)?.tree.sha ?? "", "merge", [refs.get("main") ?? "", pr.head.sha]);
      refs.set("main", sha);
      pr.state = "closed";
      pr.merged_at = new Date().toISOString();
      merged = true;
      return send({ sha, merged });
    }
    throw new Error("Unexpected path " + path);
  };
  return {
    api,
    refs,
    writes,
    permissions: (value: boolean) => {
      privateRepo = value;
    },
    loseReply: () => {
      stopped = true;
    },
    approve: () => {
      ready = true;
    },
  };
}
test("private managed repositories switch Actions off before seeding, recover a lost write and never adopt another project", async () => {
  const host = gitHost();
  const guard = async () => {};
  await expect(seedRepository(host.api, git, "wrong", files, guard)).rejects.toThrow("github_changed");
  host.permissions(false);
  await expect(seedRepository(host.api, git, "proof", files, guard)).rejects.toThrow("github_changed");
  host.permissions(true);
  expect(host.writes).toHaveLength(0);
  host.loseReply();
  await expect(seedRepository(host.api, git, "proof", files, guard)).rejects.toThrow("response lost");
  const written = host.writes.length;
  const repo = await seedRepository(host.api, git, "proof", files, guard);
  expect(host.writes.length).toBe(written);
  expect(host.writes.slice(0, 2)).toEqual(["PUT /actions/permissions", "PUT /contents/README.md"]);
  expect(repo.gitSha).toBe(host.refs.get("main") ?? "");
});
test("integration reuses its PR and waits for checks, revalidates staged content and detects main drift", async () => {
  const host = gitHost();
  const guard = async () => {};
  const ref = await seedRepository(host.api, git, "proof", files, guard);
  const next = { ...files, "web/index.html": "updated" };
  const digest = fingerprint(next);
  const start = await mergeApproved(host.api, ref, next, digest, guard);
  expect(start).toMatchObject({ pending: true, pull: 1 });
  expect(host.refs.get("main")).toBe(ref.gitSha);
  await expect(mergeApproved(host.api, ref, files, digest, guard)).rejects.toThrow("github_changed");
  host.approve();
  const result = await mergeApproved(host.api, ref, next, digest, guard);
  expect(result.pending).toBe(false);
  expect(result.gitSha).not.toBe(ref.gitSha);
  const retry = await mergeApproved(host.api, ref, next, digest, guard);
  expect(retry.gitSha).toBe(result.gitSha);
  expect(host.writes.filter((v) => v === "POST /pulls")).toHaveLength(1);
  expect(host.writes.filter((v) => v === "PUT /pulls/1/merge")).toHaveLength(1);
  host.refs.set("main", ref.gitSha);
  await expect(mergeApproved(host.api, ref, next, digest, guard)).rejects.toThrow();
});
test("workspace authorization checked before repository requests and rechecked on link; import is a detached copy", async () => {
  const f = await projectFixture();
  try {
    const { db, admin, editor, project, appId, viewer } = f;
    const original = await access(db, admin, appId);
    const initial = (await snapshot(db, original.app, original.app.head)).files;
    await savePolicy(db, admin, policy);
    let count = 0;
    const connected = { ...git, files: initial, private: true, actions: true, protected: true };
    const profiles: Providers = {
      ...noProviders,
      source: {
        ...githubProvider({ appId: "3", privateKey: "unused" }, { fetch, apiUrl: "https://api.github.com" }),
        connect: async (_db, _org, ref) => {
          count++;
          return ref.branch === "main"
            ? connected
            : { ...connected, branch: ref.branch, gitSha: hash(2), files: { ...initial, "readme.txt": "edit" } };
        },
        browse: async () => ({ branches: [], pulls: [], next: null }),
      },
    };
    await expect(inspectSourceRepo(db, editor, profiles, target)).rejects.toThrow();
    await expect(inspectSourceRepo(db, admin, profiles, { ...target, installationId: "6" })).rejects.toThrow();
    expect(count).toBe(0);
    const seen = await inspectSourceRepo(db, admin, profiles, target);
    const args = {
      ...target,
      project: { ...project, appId: randomUUID() },
      mode: "import" as const,
      confirmation: seen.confirmation,
    };
    await expect(importProject(db, admin, profiles, { ...args, confirmation: "a".repeat(64) })).rejects.toThrow();
    await importProject(db, admin, profiles, args);
    const detached = await context(db, admin, args.project.appId);
    expect(detached.source?.repository).toBeUndefined();
    expect(detached.source?.kind).toBe("import");
    const input = {
      ...target,
      appId,
      head: original.app.head,
      expected: original.app.revision,
      confirmation: seen.confirmation,
    };
    const linked = await linkSource(db, admin, profiles, input);
    expect((await context(db, admin, appId)).source).toMatchObject({ owned: false, kind: "link", protected: true });
    await expect(linkSource(db, admin, profiles, input)).rejects.toThrow();
    await expect(sourceBranches(db, viewer, profiles, { appId, page: 1 })).rejects.toThrow();
    const request = {
      appId,
      draftId: randomUUID(),
      title: "Existing branch",
      base: linked.head,
      branch: "feature/import",
      expected: hash(2),
    };
    const draft = await checkoutContribution(db, editor, profiles, request);
    expect((await checkoutContribution(db, editor, profiles, request)).head).toBe(draft.head);
    expect(draft.head).not.toBe(linked.head);
    expect((await access(db, admin, appId)).app.head).toBe(linked.head);
    const provider = githubProvider(
      { appId: "2", privateKey: "unused" },
      {
        fetch: (() => {
          throw new Error("not bound");
        }) as unknown as typeof fetch,
        apiUrl: "https://api.github.com",
      },
    );
    await expect(provider.connect(db, f.orgId, target)).rejects.toThrow("github_access");
  } finally {
    await f.close();
  }
});
test("a disconnected project exports cloneable Git history without unmerged or private changes", async () => {
  const f = await projectFixture();
  const root = await mkdtemp(join(tmpdir(), "bundle-test-"));
  try {
    const { db, editor, appId } = f;
    await f.accept(await f.edit(await f.open(), "web/added.txt", "published revision"));
    await f.edit(await f.open(), "private.txt", "ignore me");
    await expect(portableHistory(db, f.viewer, appId, noProviders)).rejects.toThrow();
    const data = await portableHistory(db, editor, appId, noProviders);
    const file = join(root, "p.bundle");
    await writeFile(file, data);
    const run = (...args: string[]) => {
      const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], {
        cwd: root,
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", HOME: root },
      });
      expect(result.exitCode).toBe(0);
      return result.stdout.toString().trim();
    };
    run("clone", "--bare", "--template=", file, "copy");
    expect(run("-C", "copy", "rev-list", "--count", "HEAD")).toBe("2");
    expect(run("-C", "copy", "show", "HEAD:web/added.txt")).toBe("published revision");
    expect(run("-C", "copy", "ls-tree", "-r", "--name-only", "HEAD")).not.toContain("private.txt");
  } finally {
    await rm(root, { recursive: true, force: true });
    await f.close();
  }
}, 20000);
