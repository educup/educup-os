import { createHash } from "node:crypto";
import { type Executor, eq } from "@agenteschat/db";
import { z } from "zod";
import { sha256 } from "../crypto";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { canonicalJson } from "../tools/json-schema";
import { zip } from "../zip";
import {
  type Access,
  type Caller,
  type Commit,
  commits,
  type Draft,
  drafts,
  type Files,
  need,
  type Scope,
  scoped,
} from "./access";

export const limits = {
  files: 5000,
  tree: 4 * 1024 * 1024,
  oneFile: 512 * 1024,
  read: 48 * 1024,
  returned: 200,
  edit: 125,
  change: 750_000,
  log: 8192,
};
const reserved =
  /^(?:\.git(?:modules|config)?$|\.ssh|\.npmrc|\.netrc|\.env(?:$|\.(?!example$))|__proto__|constructor|prototype|node_modules|\.svn|\.hg|\.aws|\.dev\.vars(?:\.|$)|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/i;
export function safeFile(p: string) {
  return (
    p.length > 0 &&
    p.length <= 256 &&
    p.normalize("NFC") === p &&
    !/[\u0000-\u001f<>:"\\|?*\u007f]/.test(p) &&
    !/\.(?:key|pem|p12|pfx|jks)$/i.test(p) &&
    p.split("/").every((s) => s !== "" && s.length <= 128 && !/[. ]$/.test(s) && s.trim() === s && !reserved.test(s))
  );
}
export const filePath = z.string().refine(safeFile, "Expected a relative project file");
export const edits = z
  .array(
    z
      .object({
        path: filePath,
        content: z.string().max(limits.oneFile).nullable(),
        previous: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .nullable()
          .optional(),
      })
      .strict(),
  )
  .min(1)
  .max(limits.edit);
export const fingerprint = (data: unknown) => sha256(canonicalJson(data));
export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const sortedFiles = (files: Files) => Object.keys(files).sort();
export const fileOf = (files: Files, path: string) => (Object.hasOwn(files, path) ? files[path] : undefined);
export const hashOf = (files: Files, path: string) => (Object.hasOwn(files, path) ? sha256(files[path] ?? "") : null);

export function checkTree(files: Files) {
  const paths = Object.keys(files);
  if (paths.length > limits.files) throw new ValidationError("Too many files in the app");
  const names = new Set(paths.map((s) => s.toLowerCase()));
  if (names.size !== paths.length)
    throw new ValidationError("Filenames must also be unique on a case-insensitive filesystem");
  let total = 0;
  for (const p of paths) {
    const text = files[p];
    if (!safeFile(p) || typeof text !== "string" || text.includes("\0") || Buffer.from(text).toString() !== text)
      throw new ValidationError("Invalid project path or non-text file");
    const parts = p.toLowerCase().split("/");
    while (parts.length > 1) {
      parts.pop();
      if (names.has(parts.join("/"))) throw new ValidationError("A file cannot also be a directory");
    }
    const size = Buffer.byteLength(text);
    total += size + Buffer.byteLength(p);
    if (size > limits.oneFile || total > limits.tree)
      throw new ValidationError("Project snapshot exceeds the size limit");
    if (
      /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{32,}|github_pat_[A-Za-z0-9_]{32,}|sk_live_[a-zA-Z0-9]{20,})\b/.test(
        text,
      )
    )
      throw new ValidationError("Use an environment binding for credentials");
  }
  return { count: paths.length, bytes: total };
}

export function applyEdits(files: Files, changes: z.infer<typeof edits>) {
  const next = { ...files };
  const seen = new Set<string>();
  let size = 0;
  for (const { path, content, previous } of changes) {
    if (!safeFile(path) || seen.has(path)) throw new ValidationError("Each edit must address a unique project file");
    seen.add(path);
    if (previous !== undefined && hashOf(files, path) !== previous)
      throw new ConflictError("Review the current file before overwriting it", "draft_conflict", { paths: [path] });
    if (content === null) {
      if (!Object.hasOwn(next, path)) throw new NotFoundError();
      delete next[path];
    } else {
      size += Buffer.byteLength(content);
      if (size > limits.change) throw new ValidationError("Split large updates into smaller checkpoints");
      next[path] = content;
    }
  }
  checkTree(next);
  return next;
}

export function delta(base: Files, next: Files) {
  return Array.from(new Set([...Object.keys(base), ...Object.keys(next)]))
    .sort()
    .filter((path) => fileOf(base, path) !== fileOf(next, path));
}
export function combine(base: Files, head: Files, current: Files) {
  const files = { ...current };
  const conflicts: string[] = [];
  for (const path of delta(base, head)) {
    if (fileOf(base, path) !== fileOf(current, path) && fileOf(current, path) !== fileOf(head, path)) {
      conflicts.push(path);
      continue;
    }
    if (!Object.hasOwn(head, path)) delete files[path];
    else files[path] = head[path] ?? "";
  }
  if (!conflicts.length) checkTree(files);
  return { files, conflicts };
}

export function tree(files: Files, query = "", offset = 0, limit = 100) {
  const paths = sortedFiles(files).filter((p) => p.toLowerCase().includes(query.toLowerCase()));
  const page = paths.slice(offset, offset + Math.min(limit, limits.returned));
  return {
    total: paths.length,
    items: page.map((path) => ({ path, bytes: Buffer.byteLength(files[path] ?? ""), hash: hashOf(files, path) })),
    next: offset + page.length < paths.length ? offset + page.length : null,
  };
}

export function readFile(files: Files, path: string, offset = 0, limit = limits.read) {
  const text = fileOf(files, path);
  if (text === undefined) throw new NotFoundError();
  if (offset > text.length) throw new ValidationError("File offset is past the end");
  let end = Math.min(text.length, offset + Math.min(limit, limits.read));
  if (end > offset + 1 && /[\ud800-\udbff]/.test(text.charAt(end - 1))) end--;
  return {
    path,
    hash: sha256(text),
    content: text.slice(offset, end),
    size: text.length,
    next: end < text.length ? end : null,
  };
}

export function search(files: Files, needle: string, prefix = "", offset = 0) {
  const matches: { path: string; line: number; column: number; snippet: string }[] = [];
  const q = needle.toLowerCase();
  let skipped = 0;
  for (const path of sortedFiles(files)) {
    if (!path.startsWith(prefix)) continue;
    let row = 0;
    for (const line of (files[path] ?? "").split("\n")) {
      row++;
      const at = line.toLowerCase().indexOf(q);
      if (at === -1) continue;
      if (skipped++ < offset) continue;
      if (matches.length >= 80) return { matches, next: offset + matches.length };
      matches.push({ path, line: row, column: at + 1, snippet: line.slice(Math.max(0, at - 90), at + 154) });
    }
  }
  return { matches, next: null };
}

export function compare(base: Files, head: Files, offset = 0, path?: string) {
  const paths = delta(base, head);
  const items = paths
    .slice(offset, offset + 100)
    .map((p) => ({ path: p, before: hashOf(base, p), after: hashOf(head, p) }));
  if (path && !paths.includes(path)) throw new NotFoundError();
  return {
    total: paths.length,
    items,
    next: offset + items.length < paths.length ? offset + items.length : null,
    ...(path
      ? {
          path,
          before: Object.hasOwn(base, path) ? readFile(base, path) : null,
          after: Object.hasOwn(head, path) ? readFile(head, path) : null,
        }
      : {}),
  };
}
export function archive(files: Files) {
  checkTree(files);
  return Buffer.from(zip(sortedFiles(files).map((p) => [p, files[p] ?? ""] as [string, string])));
}

export async function checkpoint(
  db: Executor,
  actor: Caller,
  appId: string,
  files: Files,
  meta: { parent: string | null; draftId?: string; mergedFrom?: string; message: string; gitSha?: string },
) {
  checkTree(files);
  const data = { orgId: actor.orgId, appId, files, actorId: actor.userId, ...meta };
  const sha = fingerprint(data);
  await db
    .insert(commits)
    .values({ ...data, sha })
    .onConflictDoNothing();
  return sha;
}
export async function snapshot(db: Executor, app: Scope, sha: string): Promise<Commit> {
  const [revision] = await db
    .select()
    .from(commits)
    .where(scoped(commits, app, eq(commits.sha, sha)));
  if (!revision) throw new NotFoundError();
  return revision;
}
export function seeDraft(a: Access, draft: Draft, edit = false) {
  const mine =
    draft.ownerId === a.actor.userId &&
    (!draft.agentId || !a.actor.principal || draft.agentId === a.actor.principal.id);
  const review = ["submitted", "accepted", "conflict"].includes(draft.state) && a.rights.has("review");
  if (edit)
    return mine && a.rights.has("edit") && ["active", "sleeping", "submitted", "conflict"].includes(draft.state);
  return a.rights.has("source") && (mine || review || draft.sharedWith.includes(a.actor.userId));
}
export async function draftFor(db: Executor, a: Access, draftId: string, edit = false) {
  const [draft] = await db
    .select()
    .from(drafts)
    .where(scoped(drafts, a.app, eq(drafts.id, draftId)));
  if (!draft || !seeDraft(a, draft, edit)) throw new NotFoundError();
  return draft;
}
export async function visibleCommit(db: Executor, a: Access, sha: string) {
  need(a, "source");
  const c = await snapshot(db, a.app, sha);
  if (c.draftId) await draftFor(db, a, c.draftId);
  return c;
}
