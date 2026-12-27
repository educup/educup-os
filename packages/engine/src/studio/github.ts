import { readCapped } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import { z } from "zod";
import { ForbiddenError } from "../errors";
import {
  type AppPermissions,
  appRepoToken,
  boundInstallations,
  type GitHubAppConfig,
  type GitHubHttp,
  installationToken,
} from "../git/github-app";
import { branch, type Files, slug, uuid } from "./access";
import { exportRemote } from "./gitbundle";
import {
  invalid,
  ProviderFailure,
  type Recheck,
  type RepoRef,
  type RepoTarget,
  type SourceProvider,
} from "./providers";
import { checkTree, delta, fingerprint, limits, safeFile, sortedFiles } from "./source";

const numberId = z.string().regex(/^[1-9][0-9]{0,15}$/);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const name = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/)
  .refine((v) => !v.toLowerCase().endsWith(".git"));
export const repository = z
  .string()
  .max(140)
  .refine((v) => {
    const [owner, repo, ...rest] = v.split("/");
    return !rest.length && slug.safeParse(owner).success && name.safeParse(repo).success;
  });
export const gitTarget = z.object({ repository, installationId: numberId, branch, repoId: numberId.optional() });
export const sourceRef = (raw: Record<string, unknown>) =>
  gitTarget.extend({ repoId: numberId, gitSha: sha }).parse(raw);
export const generatedRepo = (owner: string, appId: string) => slug.parse(owner) + "/app-" + uuid.parse(appId);
const badData = () => invalid("github_response");
const changed = () => new ProviderFailure("conflict", "github_changed");
const unavailable = () => new ProviderFailure("refused", "github_access");
const enc = encodeURIComponent;
type Method = "POST" | "PUT" | "GET" | "PATCH";
type Options = { method?: Method; body?: unknown; missing?: boolean; guard?: Recheck };
export type GitHubTransport = <S extends z.ZodType>(
  path: string,
  shape: S,
  options?: Options,
) => Promise<z.output<S> | null>;
const integer = z.number().int().positive();
const info = z.object({
  id: integer,
  full_name: z.string(),
  description: z.string().nullable(),
  private: z.boolean(),
  archived: z.boolean(),
  disabled: z.boolean().optional(),
  default_branch: branch,
  size: z.number().int().nonnegative(),
});
const reference = z.object({ object: z.object({ sha }) });
const pull = z.object({
  number: integer,
  head: z.object({ ref: z.string(), sha, repo: z.object({ id: integer }).nullable() }),
  base: z.object({ ref: z.string() }),
  draft: z.boolean().optional(),
  state: z.enum(["open", "closed"]),
  merged_at: z.string().nullable(),
});
const gitCommit = z.object({ sha, tree: z.object({ sha }), parents: z.array(z.object({ sha })), message: z.string() });
const file = z.object({ path: z.string(), mode: z.string(), type: z.string(), size: z.number().optional(), sha });
type Tree = Map<string, z.output<typeof file>>;
const maxRequests = 2500;

function transport(http: GitHubHttp, token: string): GitHubTransport {
  let remaining = maxRequests;
  return async (path, shape, options = {}) => {
    if (!path.startsWith("/") || path.startsWith("//") || --remaining < 0) throw invalid("github_request_limit");
    const { method = "GET", body, guard } = options;
    if (method !== "GET" && !guard) throw new ForbiddenError();
    await guard?.();
    let res: Response;
    try {
      res = await http.fetch(http.apiUrl + path, {
        method,
        signal: AbortSignal.timeout(30000),
        redirect: "error",
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "workspace-projects",
          authorization: "Bearer " + token,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ProviderFailure(method === "GET" ? "busy" : "unknown", "github_unreachable");
    }
    if (res.status === 404 && options.missing) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0"))
        throw new ProviderFailure("busy", "github_rate", 60000);
      if ([409, 422].includes(res.status)) throw changed();
      if ([401, 403, 404].includes(res.status)) throw unavailable();
      throw new ProviderFailure(res.status >= 500 ? "unknown" : "failed", "github_request");
    }
    if (res.status === 204) return null;
    const bytes = await readCapped(res, 3_200_000);
    if (!bytes) throw badData();
    try {
      return shape.parse(JSON.parse(Buffer.from(bytes).toString()));
    } catch {
      throw badData();
    }
  };
}
const expectData = <T>(value: T | null) => {
  if (value === null) throw badData();
  return value;
};
const gitPath = (repository: string) => "/repos/" + repository;
const refPath = (repo: string, ref: string) => gitPath(repo) + "/git/ref/heads/" + ref.split("/").map(enc).join("/");
const currentRef = async (api: GitHubTransport, r: RepoTarget, missing = false) =>
  (await api(refPath(r.repository, r.branch), reference, { missing }))?.object.sha;

async function metadata(api: GitHubTransport, r: RepoTarget) {
  const meta = expectData(await api(gitPath(r.repository), info));
  if (
    (r.repoId && r.repoId !== String(meta.id)) ||
    meta.full_name.toLowerCase() !== r.repository.toLowerCase() ||
    meta.archived ||
    meta.disabled
  )
    throw changed();
  return meta;
}
async function listTree(api: GitHubTransport, r: RepoTarget, revision: string) {
  const prefix = gitPath(r.repository);
  const commit = expectData(await api(prefix + "/git/commits/" + sha.parse(revision), gitCommit));
  const tree = expectData(
    await api(
      prefix + "/git/trees/" + commit.tree.sha + "?recursive=1",
      z.object({ truncated: z.boolean(), tree: z.array(file).max(15_000) }),
    ),
  );
  if (tree.truncated || commit.sha !== revision) throw invalid("github_tree_limit");
  let bytes = 0;
  const entries: Tree = new Map();
  for (const item of tree.tree) {
    if (item.type === "tree") continue;
    if (
      item.type !== "blob" ||
      !["100644", "100755"].includes(item.mode) ||
      !safeFile(item.path) ||
      entries.has(item.path)
    )
      throw invalid("github_incompatible");
    bytes += item.size ?? limits.tree + 1;
    if (bytes > limits.tree || entries.size >= limits.files || Number(item.size) > limits.oneFile)
      throw invalid("github_tree_limit");
    entries.set(item.path, item);
  }
  return { entries, commit };
}
async function readTree(api: GitHubTransport, r: RepoTarget, head: string) {
  const { entries, commit } = await listTree(api, r, head);
  const objects = [...new Set([...entries.values()].map((v) => v.sha))];
  const contents = new Map<string, string>();
  if (objects.length > maxRequests - 50) throw invalid("github_request_limit");
  for (let i = 0; i < objects.length; i += 6) {
    await Promise.all(
      objects.slice(i, i + 6).map(async (hash) => {
        const blob = expectData(
          await api(
            gitPath(r.repository) + "/git/blobs/" + hash,
            z.object({ sha, encoding: z.literal("base64"), content: z.string().max(850000) }),
          ),
        );
        const bytes = Buffer.from(blob.content, "base64");
        if (blob.sha !== hash || bytes.length > limits.oneFile) throw badData();
        try {
          contents.set(hash, new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
        } catch {
          throw invalid("github_incompatible");
        }
      }),
    );
  }
  const files: Files = Object.fromEntries([...entries].map(([path, row]) => [path, contents.get(row.sha) ?? ""]));
  checkTree(files);
  return { commit, entries, files };
}

/** Never overwrite an imported workflow, change the default branch or fast-forward the protected
 * target directly. A new private repository is initialized only after Actions is disabled. */
async function commitChanges(api: GitHubTransport, r: RepoRef, files: Files, message: string, guard: Recheck) {
  checkTree(files);
  const { commit, entries, files: old } = await readTree(api, r, r.gitSha);
  const changedPaths = delta(old, files);
  if (!changedPaths.length) return r.gitSha;
  if (changedPaths.some((p) => p.toLowerCase().startsWith(".github/")))
    throw new ForbiddenError("Review GitHub workflows separately");
  const prefix = gitPath(r.repository) + "/git";
  const tree = changedPaths.map((path) => ({
    path,
    mode: entries.get(path)?.mode ?? "100644",
    type: "blob",
    ...(Object.hasOwn(files, path) ? { content: files[path] } : { sha: null }),
  }));
  const created = expectData(
    await api(prefix + "/trees", z.object({ sha }), {
      method: "POST",
      body: { base_tree: commit.tree.sha, tree },
      guard,
    }),
  );
  const submitted = expectData(
    await api(prefix + "/commits", z.object({ sha }), {
      method: "POST",
      body: { message, tree: created.sha, parents: [r.gitSha] },
      guard,
    }),
  );
  return submitted.sha;
}
async function checkFiles(api: GitHubTransport, r: RepoTarget, head: string, files: Files) {
  const actual = await readTree(api, r, head);
  if (fingerprint(actual.files) !== fingerprint(files)) throw changed();
  return actual.commit;
}

export async function seedRepository(api: GitHubTransport, r: RepoTarget, proof: string, files: Files, guard: Recheck) {
  checkTree(files);
  const path = gitPath(r.repository);
  const meta = await metadata(api, r);
  if (!meta.private || meta.description !== proof) throw changed();
  const target = { ...r, branch: meta.default_branch, repoId: String(meta.id) };
  const setting = path + "/actions/permissions";
  const enabled = async () => expectData(await api(setting, z.object({ enabled: z.boolean() }))).enabled;
  if (await enabled()) {
    // The marker belongs to this single provisioning request. Do not adopt a repository with prior contents.
    if (meta.size > 0 || (await currentRef(api, target, true))) throw changed();
    await api(setting, z.unknown(), { method: "PUT", body: { enabled: false }, guard });
    if (await enabled()) throw unavailable();
  }
  const seed = "Create workspace project";
  const stage = "Initialize workspace project";
  let head = await currentRef(api, target, true);
  if (!head) {
    const first = Object.hasOwn(files, "README.md") ? "README.md" : sortedFiles(files)[0];
    if (!first || first.startsWith(".github/")) throw invalid("empty_project");
    const result = expectData(
      await api(path + "/contents/" + first.split("/").map(enc).join("/"), z.object({ commit: z.object({ sha }) }), {
        method: "PUT",
        body: { message: seed, content: Buffer.from(files[first] ?? "").toString("base64") },
        guard,
      }),
    );
    head = result.commit.sha;
  }
  const initial = await readTree(api, target, head);
  if (fingerprint(initial.files) !== fingerprint(files)) {
    if (
      initial.commit.parents.length ||
      initial.commit.message.trim() !== seed ||
      Object.keys(initial.files).length !== 1 ||
      Object.entries(initial.files).some(([p, value]) => value !== files[p])
    )
      throw changed();
    const next = await commitChanges(api, { ...target, gitSha: head }, files, stage, guard);
    await api(path + "/git/refs/heads/" + target.branch.split("/").map(enc).join("/"), reference, {
      method: "PATCH",
      body: { sha: next, force: false },
      guard,
    });
    head = next;
  }
  if ((await currentRef(api, target)) !== head || (await enabled())) throw changed();
  await checkFiles(api, target, head, files);
  return { ...target, gitSha: head };
}

export async function mergeApproved(api: GitHubTransport, r: RepoRef, files: Files, digest: string, guard: Recheck) {
  const meta = await metadata(api, r);
  const path = gitPath(r.repository);
  const branchName = "workspace/review-" + digest.slice(0, 24);
  const message = "Update workspace app " + digest;
  const priors = expectData(
    await api(
      path +
        "/pulls?state=all&head=" +
        enc(r.repository.split("/")[0] + ":" + branchName) +
        "&base=" +
        enc(r.branch) +
        "&per_page=10",
      z.array(pull),
    ),
  );
  let existing = priors.find(
    (row) => row.head.repo?.id === meta.id && row.head.ref === branchName && row.base.ref === r.branch,
  );
  const current = await currentRef(api, r);
  if (current !== r.gitSha) {
    if (!current || !existing?.merged_at) throw changed();
    const merged = await checkFiles(api, r, current, files);
    if (!merged.parents.some((p) => p.sha === r.gitSha)) throw changed();
    return { gitSha: current, pending: false, pull: existing.number };
  }
  let stage = await currentRef(api, { ...r, branch: branchName }, true);
  if (!stage) {
    stage = await commitChanges(api, r, files, message, guard);
    if (stage === current) return { gitSha: current, pending: false };
    await api(path + "/git/refs", reference, {
      method: "POST",
      body: { ref: "refs/heads/" + branchName, sha: stage },
      guard,
    });
  }
  const staged = await checkFiles(api, r, stage, files);
  if (staged.parents.length !== 1 || staged.parents[0]?.sha !== current || staged.message.trim() !== message)
    throw changed();
  if (!existing)
    existing = expectData(
      await api(path + "/pulls", pull, {
        method: "POST",
        body: {
          title: "feat: update workspace application",
          body: "Approved workspace application revision " + digest,
          base: r.branch,
          head: branchName,
        },
        guard,
      }),
    );
  const receipt = { pull: existing.number, link: "https://github.com/" + r.repository + "/pull/" + existing.number };
  if (
    existing.head.sha !== stage ||
    existing.state === "closed" ||
    existing.head.repo?.id !== meta.id ||
    existing.base.ref !== r.branch ||
    existing.draft
  )
    throw changed();
  // Require an up-to-date, mergeable PR. GitHub enforces branch protection and any additional reviews.
  const latest = expectData(
    await api(
      path + "/pulls/" + existing.number,
      pull.extend({ mergeable: z.boolean().nullable(), mergeable_state: z.string() }),
    ),
  );
  if (latest.head.sha !== stage || (await currentRef(api, r)) !== current) throw changed();
  if (!latest.mergeable || latest.mergeable_state !== "clean") return { ...receipt, pending: true, gitSha: current };
  const outcome = expectData(
    await api(path + "/pulls/" + existing.number + "/merge", z.object({ sha, merged: z.boolean() }), {
      method: "PUT",
      body: { sha: stage, merge_method: "merge" },
      guard,
    }),
  );
  if (!outcome.merged || (await currentRef(api, r)) !== outcome.sha) throw changed();
  await checkFiles(api, r, outcome.sha, files);
  return { gitSha: outcome.sha, pending: false, ...receipt };
}
export function githubProvider(app: GitHubAppConfig, http: GitHubHttp): SourceProvider {
  const installations = async (db: Database, orgId: string) =>
    (await boundInstallations(db, orgId))
      .filter((x) => x.accountType === "Organization")
      .map((row) => ({ id: String(row.installationId), owner: row.accountLogin }));
  const authorize = async (db: Database, orgId: string, id: string, owner: string) => {
    if (!(await installations(db, orgId)).some((r) => r.id === id && r.owner.toLowerCase() === owner.toLowerCase()))
      throw unavailable();
  };
  const scoped = async (
    db: Database,
    orgId: string,
    target: RepoTarget,
    permissions: AppPermissions | AppPermissions[] = { contents: "read" },
  ) => {
    const r = gitTarget.parse(target);
    const [owner = "", repo = ""] = r.repository.split("/");
    await authorize(db, orgId, r.installationId, owner);
    const credential = await appRepoToken(app, http, { db, orgId }, owner, repo, permissions);
    if (!("token" in credential) || String(credential.installationId) !== r.installationId) throw unavailable();
    return { api: transport(http, credential.token), token: credential.token };
  };
  const readOnly = { contents: "read" } as const;
  return {
    installations,
    async connect(db, orgId, target) {
      const r = gitTarget.parse(target);
      const { api } = await scoped(db, orgId, r, [{ contents: "read", administration: "read" }, readOnly]);
      const meta = await metadata(api, r);
      const branchInfo = expectData(
        await api(
          gitPath(r.repository) + "/branches/" + enc(r.branch),
          z.object({ commit: z.object({ sha }), protected: z.boolean() }),
        ),
      );
      const head = branchInfo.commit.sha;
      const { files } = await readTree(api, r, head);
      let actions: boolean | null = null;
      try {
        actions = expectData(
          await api(gitPath(r.repository) + "/actions/permissions", z.object({ enabled: z.boolean() })),
        ).enabled;
      } catch (e) {
        if (!(e instanceof ProviderFailure) || e.kind !== "refused") throw e;
      }
      if ((await currentRef(api, r)) !== head) throw changed();
      await authorize(db, orgId, r.installationId, r.repository.split("/")[0] ?? "");
      return {
        ...r,
        gitSha: head,
        repoId: String(meta.id),
        files,
        protected: branchInfo.protected,
        private: meta.private,
        actions,
      };
    },
    async provision(db, a, installationId, owner, identity, files, guard) {
      const repository = generatedRepo(owner, a.appId);
      await authorize(db, a.orgId, installationId, owner);
      const observe = async () => {
        await guard();
        await authorize(db, a.orgId, installationId, owner);
      };
      const token = await installationToken(app, http, { db, orgId: a.orgId }, Number(installationId), {
        administration: "write",
      });
      if (!token) throw unavailable();
      const admin = transport(http, token);
      const proof = "Managed app " + identity;
      const existing = await admin(gitPath(repository), info, { missing: true });
      const meta =
        existing ??
        expectData(
          await admin("/orgs/" + owner + "/repos", info, {
            method: "POST",
            body: {
              name: repository.split("/")[1],
              description: proof,
              private: true,
              auto_init: false,
              has_issues: false,
              has_projects: false,
              has_wiki: false,
            },
            guard: observe,
          }),
        );
      if (meta.full_name.toLowerCase() !== repository.toLowerCase() || !meta.private || meta.description !== proof)
        throw changed();
      const target = { installationId, repository, repoId: String(meta.id), branch: meta.default_branch };
      const { api } = await scoped(db, a.orgId, target, { administration: "write", contents: "write" });
      return seedRepository(api, target, proof, files, observe);
    },
    async browse(db, a, target, page) {
      const { api } = await scoped(db, a.orgId, target, { contents: "read", pull_requests: "read" });
      const meta = await metadata(api, target);
      const suffix = "?per_page=50&page=" + z.number().int().min(1).max(100).parse(page);
      const prefix = gitPath(target.repository);
      const branches = expectData(
        await api(
          prefix + "/branches" + suffix,
          z.array(z.object({ name: branch, protected: z.boolean(), commit: z.object({ sha }) })),
        ),
      );
      const pulls = expectData(await api(prefix + "/pulls" + suffix, z.array(pull)));
      return {
        branches: branches.map((b) => ({ name: b.name, sha: b.commit.sha, protected: b.protected })),
        pulls: pulls
          .filter((row) => row.head.repo?.id === meta.id)
          .map((row) => ({
            number: row.number,
            head: row.head.ref,
            base: row.base.ref,
            link: "https://github.com/" + target.repository + "/pull/" + row.number,
            sha: row.head.sha,
            draft: !!row.draft,
          })),
        next: (branches.length === 50 || pulls.length === 50) && page < 100 ? page + 1 : null,
      };
    },
    async integrate(db, a, target, files, proof, guard) {
      const { api } = await scoped(db, a.orgId, target, { contents: "write", pull_requests: "write" });
      return mergeApproved(api, target, files, proof, async () => {
        await guard();
        await authorize(db, a.orgId, target.installationId, target.repository.split("/")[0] ?? "");
      });
    },
    async exportHistory(db, a, target) {
      const { api, token } = await scoped(db, a.orgId, target, readOnly);
      const meta = await metadata(api, target);
      if (meta.size > 46000) throw invalid("git_export_limit");
      const data = await exportRemote(target, token);
      await authorize(db, a.orgId, target.installationId, target.repository.split("/")[0] ?? "");
      return data;
    },
  };
}
