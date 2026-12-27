import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCapped } from "@agenteschat/adapters";
import { type Database, eq } from "@agenteschat/db";
import { ConflictError } from "../errors";
import { wikiGitEnvironment } from "../wiki-git-repository";
import { access, type Caller, commits, event, need, scoped, sessionOnly } from "./access";
import { checkProvider, invalid, type Providers, type RepoRef } from "./providers";
import { checkTree, sortedFiles } from "./source";

const maxBundle = 48 * 1024 * 1024;
async function bare<T>(
  use: (
    cmd: (args: string[], stdin?: string, network?: Record<string, string>) => Promise<string>,
    cwd: string,
  ) => Promise<T>,
) {
  const cwd = await mkdtemp(join(tmpdir(), "project-export-"));
  const command = async (args: string[], input?: string, network?: Record<string, string>) => {
    const child = Bun.spawn(
      ["git", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "fetch.fsckObjects=true", ...args],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_LITERAL_PATHSPECS: "1",
          ...network,
        },
        stdout: "pipe",
        stderr: "ignore",
        stdin: input === undefined ? "ignore" : Buffer.from(input),
      },
    );
    const timer = setTimeout(() => child.kill("SIGKILL"), 90000);
    try {
      const bytes = await readCapped(new Response(child.stdout), 200000);
      if (!bytes || (await child.exited) !== 0) throw invalid("git_export_failed");
      return Buffer.from(bytes).toString().trim();
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
    }
  };
  try {
    await command(["init", "--bare", "--quiet", "--template=", "-b", "main"]);
    return await use(command, cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
type Command = (args: string[], stdin?: string, network?: Record<string, string>) => Promise<string>;
async function bundle(git: Command, cwd: string, ref: string) {
  await git(["symbolic-ref", "HEAD", ref]);
  await git(["bundle", "create", "project.bundle", ref, "HEAD"]);
  if ((await stat(join(cwd, "project.bundle"))).size > maxBundle) throw invalid("git_export_limit");
  await git(["bundle", "verify", "project.bundle"]);
  return readFile(join(cwd, "project.bundle"));
}
export async function exportRemote(target: RepoRef, token: string) {
  const remote = "https://github.com/" + target.repository + ".git";
  const env = await wikiGitEnvironment({
    remote,
    branch: target.branch,
    directory: "",
    authorization: "Basic " + Buffer.from("x-access-token:" + token).toString("base64"),
  });
  return bare(async (git, cwd) => {
    const ref = "refs/heads/" + target.branch;
    await git(["check-ref-format", ref]);
    await git(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", remote, ref + ":" + ref], undefined, env);
    if ((await git(["rev-parse", "--verify", ref])) !== target.gitSha)
      throw new ConflictError("The branch changed. Review the new source.");
    return bundle(git, cwd, ref);
  });
}
export async function portableHistory(db: Database, actor: Caller, appId: string, profiles: Providers) {
  sessionOnly(actor);
  const a = await access(db, actor, appId);
  need(a, "source");
  const { app } = a;
  let data: Buffer;
  if (app.source.repository) {
    const { sourceRef } = await import("./github");
    data = await checkProvider(profiles.source, "github").exportHistory(db, app, sourceRef(app.source));
  } else {
    const chain: Array<typeof commits.$inferSelect> = [];
    let revision: string | null = app.head;
    let bytes = 0;
    while (revision) {
      const [row]: Array<typeof commits.$inferSelect> = await db
        .select()
        .from(commits)
        .where(scoped(commits, app, eq(commits.sha, revision)));
      if (!row || row.draftId) throw new ConflictError("Missing integrated version");
      bytes += checkTree(row.files).bytes;
      if (bytes > maxBundle * 4 || chain.length >= 2000) throw invalid("git_export_limit");
      chain.push(row);
      revision = row.parent;
    }
    data = await bare(async (git, cwd) => {
      let parent = "";
      const blobs = new Map<string, string>();
      for (const v of chain.reverse()) {
        await git(["read-tree", "--empty"]);
        const changes: string[] = [];
        for (const path of sortedFiles(v.files)) {
          const content = v.files[path] ?? "";
          let blob = blobs.get(content);
          if (!blob) {
            blob = await git(["hash-object", "-w", "--stdin"], content);
            blobs.set(content, blob);
          }
          changes.push("100644 " + blob + "\t" + path + "\0");
        }
        await git(["update-index", "-z", "--index-info"], changes.join(""));
        const tree = await git(["write-tree"]);
        parent = await git(
          [
            "-c",
            "user.name=Workspace",
            "-c",
            "user.email=workspace@example.invalid",
            "commit-tree",
            tree,
            ...(parent ? ["-p", parent] : []),
          ],
          v.message + "\n\nWorkspace revision " + v.sha + "\n",
        );
      }
      await git(["update-ref", "refs/heads/main", parent]);
      return bundle(git, cwd, "refs/heads/main");
    });
  }
  const current = await access(db, actor, appId);
  need(current, "source");
  if (current.app.head !== app.head || current.app.revision !== app.revision)
    throw new ConflictError("Project changed during export");
  await event(db, actor, appId, "history_export", { revision: app.head });
  return data;
}
