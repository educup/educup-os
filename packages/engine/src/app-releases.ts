import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { and, type Database, eq, schema } from "@agenteschat/db";
import { z } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { readZip } from "./zip";

const execute = promisify(execFile);
const table = schema.appReleases;
const seq = z.number().int().nonnegative();
const scope = { projectId: z.uuid() };
export const releaseCommands = [
  z.object({ ...scope, action: z.literal("queue"), expected: seq, base: seq }).strict(),
  z
    .object({ ...scope, action: z.enum(["publish", "cancel", "rollback", "download"]), sequence: seq, base: seq })
    .strict(),
] as const;
type Action = z.infer<(typeof releaseCommands)[number]>;
const digest = (archive: string) => createHash("sha256").update(Buffer.from(archive, "base64")).digest("hex");

// Only server-generated files enter the temporary Git repository. No checkout, hooks or inherited Git settings.
async function build(archive: string, previous?: { bundle: string | null; commit: string }) {
  const root = await mkdtemp(join(tmpdir(), "app-release-"));
  try {
    const git = async (...args: string[]) =>
      (
        await execute("git", ["-c", "core.hooksPath=/dev/null", ...args], {
          cwd: root,
          timeout: 5000,
          env: {
            PATH: process.env.PATH,
            HOME: root,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_ALLOW_PROTOCOL: "file",
          },
        })
      ).stdout.trim();
    await git("init", "--template=", "-b", "main");
    if (previous) {
      if (!previous.bundle) throw new ValidationError("Missing Git history");
      await writeFile(join(root, "parent.bundle"), Buffer.from(previous.bundle, "base64"));
      await git("fetch", "./parent.bundle", "refs/heads/main");
      if ((await git("rev-parse", "FETCH_HEAD")) !== previous.commit) throw new ValidationError("Invalid Git parent");
      await git("update-ref", "refs/heads/main", previous.commit);
    }
    const files = readZip(Buffer.from(archive, "base64"), { maxFiles: 4, maxBytes: 160000 });
    const names = ["index.html", "app.yaml", "AGENTS.md", "README.md"];
    for (const name of names) {
      const file = files.find((f) => f.path === name);
      if (!file?.data.length) throw new ValidationError("Incomplete static project");
      await writeFile(join(root, name), file.data);
    }
    await git("add", "--", ...names);
    await git(
      "-c",
      "user.name=Workspace",
      "-c",
      "user.email=workspace@example.com",
      "commit",
      "--allow-empty",
      "-m",
      "Static project",
    );
    const commit = await git("rev-parse", "HEAD");
    await git("bundle", "create", "project.bundle", "refs/heads/main", "HEAD");
    await git("bundle", "verify", "project.bundle");
    return { commit, bundle: (await readFile(join(root, "project.bundle"))).toString("base64") };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function localReleases(
  db: Database,
  orgId: string,
  projectId: string,
  actorId: string,
  revision: number,
  owner: boolean,
  command: Action | undefined,
  portable: () => string,
) {
  const key = and(eq(table.orgId, orgId), eq(table.projectId, projectId));
  const history = () =>
    db
      .select({
        sequence: table.sequence,
        state: table.state,
        revision: table.revision,
        base: table.base,
        target: table.target,
        commit: table.commit,
        digest: table.digest,
      })
      .from(table)
      .where(key)
      .orderBy(table.sequence);
  const rows = await history();
  const current = rows
    .slice()
    .reverse()
    .find((r) => r.state === "published" || r.state === "rollback");
  const base = current?.sequence ?? 0;
  const sequence = rows.length + 1;
  const load = async (n: number) => {
    const [row] = await db
      .select()
      .from(table)
      .where(and(key, eq(table.sequence, n)));
    if (!row?.archive || digest(row.archive) !== row.digest) throw new ValidationError("Invalid local release");
    return { ...row, archive: row.archive };
  };
  if (command && command.action !== "download" && !owner) throw new ForbiddenError();
  let archive: string | undefined;
  let bundle: string | undefined;
  if (command) {
    if (command.base !== base)
      throw new ConflictError("Review the current release", "version_conflict", { revision: base });
    const common = { orgId, projectId, actorId, sequence, base };
    if (command.action === "queue") {
      if (command.expected !== revision) throw new ConflictError("Review the current draft");
      const previous = rows
        .slice()
        .reverse()
        .find((r) => r.state === "published");
      if (rows.some((r) => r.state === "queued" && r.revision === revision && r.base === base))
        throw new ConflictError("Already queued");
      if (
        rows.filter((r) => r.state === "queued").length >= 4 ||
        rows.filter((r) => r.state === "published" || r.state === "queued").length >= 32
      )
        throw new ValidationError("Static release limit reached");
      const bytes = portable();
      const git = await build(bytes, previous ? await load(previous.sequence) : undefined);
      await db
        .insert(table)
        .values({ ...common, revision, ...git, digest: digest(bytes), archive: bytes, state: "queued" });
    } else {
      const target = rows.find((r) => r.sequence === command.sequence);
      if (!target) throw new NotFoundError();
      if (command.action === "download" || command.action === "rollback") {
        if (target.state !== "published" && target.state !== "rollback") throw new NotFoundError();
        if (command.action === "download" && target.sequence !== base) throw new NotFoundError();
        const source = await load(target.target ?? target.sequence);
        if (command.action === "download") {
          archive = source.archive;
          if (owner) bundle = source.bundle ?? undefined;
        } else {
          if (target.sequence === (current?.target ?? base) || target.state !== "published")
            throw new ConflictError("Select a prior publication");
          await db.insert(table).values({
            ...common,
            revision: source.revision,
            commit: source.commit,
            digest: source.digest,
            target: source.sequence,
            state: "rollback",
            decidedAt: new Date(),
          });
        }
      } else {
        if (target.state !== "queued" || rows.find((r) => r.state === "queued") !== target)
          throw new ConflictError("Review the queue head");
        if (command.action === "publish") await load(target.sequence);
        const state = command.action === "cancel" ? "cancelled" : target.base !== base ? "conflict" : "published";
        await db
          .update(table)
          .set({ state, decidedAt: new Date(), ...(state === "published" ? {} : { archive: null, bundle: null }) })
          .where(and(key, eq(table.sequence, target.sequence)));
      }
    }
  }
  const receipts = command ? await history() : rows;
  const live = receipts
    .slice()
    .reverse()
    .find((r) => r.state === "published" || r.state === "rollback");
  return { archive, bundle, releases: owner ? receipts : live ? [live] : [], publisher: owner };
}
