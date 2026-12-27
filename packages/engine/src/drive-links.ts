import {
  and,
  type Database,
  type Executor,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  schema,
  sql,
} from "@agenteschat/db";
import { SheetEngine, spreadsheetToData } from "@agenteschat/live";
import type { DriveLinkMinutes } from "@agenteschat/tokens/files";
import {
  type ArtifactActor,
  type ArtifactDeps,
  artifactFile,
  fileClosedToAgent,
  fileContentType,
  getArtifact,
  isLiveArtifactKind,
  liveSnapshotOf,
  publicLinkFile,
  storedArtifactFile,
} from "./artifacts";
import { recordAudit } from "./audit";
import { UUID } from "./authority";
import { driveLinkToken, sha256 } from "./crypto";
import { driveFolderTreeIds, listFolders } from "./drive-folders";
import { inertText } from "./email/inert";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { queueFeedback } from "./feedback";
import { writeCheckpoint } from "./live/checkpoints";
import { officePreview } from "./live/office";
import { isReadFile } from "./live/read-file";
import { docOf } from "./live/store";
import { officeFormatOf } from "./office";
import { OFFICE_LIMITS } from "./office/limits";
import { can, requireActiveMembership } from "./organizations";
import { heldFileAudiences } from "./personal-agents/admit";
import { cloudNotice } from "./standing";

const { artifacts, artifactVersions, drivePublicLinks: links, drivePublicItems: items, liveDocs } = schema;
type Link = typeof links.$inferSelect;
type Agent = Extract<ArtifactActor, { type: "agent" }>;
export type PublicLinkDeps = ArtifactDeps & { secret: string; publicUrl: string };
export interface DriveLinkTarget {
  artifactId?: string | null;
  folderId?: string | null;
}
export const DRIVE_LINK_MAX_MINUTES = 7 * 24 * 60;
const MAX_ITEMS = 5000;
const missing = () => new NotFoundError("This link is unavailable", "drive.link_unavailable");
const tooManyFiles = () => new ValidationError("Share a smaller folder", "drive.too_many_files", { limit: MAX_ITEMS });
const person = (userId: string) => ({ type: "person" as const, userId });
const targetOf = (a: DriveLinkTarget) =>
  a.artifactId
    ? eq(links.artifactId, a.artifactId)
    : a.folderId
      ? eq(links.folderId, a.folderId)
      : and(isNull(links.artifactId), isNull(links.folderId));
/** What whoever may share the file reads of an end by the operator, null while there is none. */
const endedView = (link: Link | undefined) => (link?.endedAt ? { reason: link.endedReason, ...cloudNotice() } : null);

/** The operator ended the file's public link: no new one, and no change to it, until they undo it. */
export class PublicLinkEndedError extends ForbiddenError {
  constructor(readonly ended: NonNullable<ReturnType<typeof endedView>>) {
    super(`This file's public link was ended: ${ended.reason}`, "drive.link_ended", ended);
    this.name = "PublicLinkEndedError";
  }
}

/** One at a time per file: replacing its link and ending it never cross. An id sent in capitals is the same file's. */
const lockFileLink = (tx: Executor, orgId: string, artifactId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${artifactId}`.toLowerCase()}))`);

const shared = and(isNull(artifacts.channelId), eq(artifacts.share, "everyone"));
const active = (orgId: string) =>
  and(eq(artifacts.orgId, orgId), eq(artifacts.inDrive, true), isNull(artifacts.deletedAt));
const unexpired = () => or(isNull(links.expiresAt), gt(links.expiresAt, new Date()));

/** A manager can copy the same opaque address again. Even a file address carries no name, id or version. */
function linkView(deps: PublicLinkDeps, row: Link) {
  const token = driveLinkToken(deps.secret, row.id);
  if (sha256(token) !== row.tokenHash) return null;
  const origin = deps.publicUrl.replace(/\/$/, "");
  return {
    id: row.id,
    url: `${origin}/s/${token}`,
    viewUrl: `${origin}/api/public-drive/${token}/view`,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

/**
 * EducUp fork: a file a reached personal run wrote into keeps its words to that run's audience (ADR 0283 §13), so no
 * public link carries it: refused for one file, left out of a folder's, and not served if it became one since.
 */
const heldFile = async (db: Database, artifactId: string) => (await heldFileAudiences(db, artifactId)).length > 0;
const HELD_PUBLIC = "This file holds words kept to fewer people, so it can't have a public link";

const linkExpiry = (minutes: DriveLinkMinutes) => {
  if (minutes === "never") return null;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > DRIVE_LINK_MAX_MINUTES)
    throw new ValidationError("Choose between one minute and seven days");
  return new Date(Date.now() + minutes * 60_000);
};

async function authorize(deps: ArtifactDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  if (target.artifactId && target.folderId) throw new ValidationError("Choose one target");
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  if (target.artifactId) return publicLinkFile(deps, orgId, userId, target.artifactId, agent);
  if (!can(membership, "administrator"))
    throw new ForbiddenError("Only administrators can publish the shared Drive or a folder");
  return null;
}

type Selection = { artifactId: string; version: number; title: string; path: string[] };

/** A collection includes only the shared Drive itself. Conversation files (even public channels),
 * private uploads, new files and later versions never enter it by accident. */
async function selectFiles(deps: ArtifactDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  const { db } = deps;
  const file = await authorize(deps, userId, orgId, target, agent);
  if (file && (await heldFile(db, file.id))) throw new ForbiddenError(HELD_PUBLIC, "artifact.sharing_forbidden");
  if (file) {
    const [live] = isLiveArtifactKind(file.kind)
      ? await db
          .select({ head: liveDocs.headSeq })
          .from(liveDocs)
          .where(and(eq(liveDocs.orgId, orgId), eq(liveDocs.artifactId, file.id)))
      : [];
    return {
      title: file.title,
      live: live?.head ?? null,
      files: [{ artifactId: file.id, version: file.currentVersion, title: file.title, path: [] as string[] }],
    };
  }
  const folders = await listFolders(db, person(userId), orgId);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const root = target.folderId ? byId.get(target.folderId) : null;
  if (target.folderId && !root) throw new NotFoundError("Folder not found");
  const paths = new Map<string, string[]>();
  for (const folder of folders) {
    const path: string[] = [];
    let cursor: string | null = folder.id;
    while (cursor && cursor !== root?.id && path.length <= folders.length) {
      const here = byId.get(cursor);
      if (!here) break;
      path.unshift(here.name);
      cursor = here.parentId;
    }
    if (cursor === (root?.id ?? null)) paths.set(folder.id, path);
  }
  const files: Selection[] = [];
  const rows = await db
    .select({
      artifactId: artifacts.id,
      version: artifacts.currentVersion,
      title: artifacts.title,
      folderId: artifacts.folderId,
    })
    .from(artifacts)
    .where(
      and(
        active(orgId),
        shared,
        root ? inArray(artifacts.folderId, [...paths.keys()]) : undefined,
        agent ? not(fileClosedToAgent(agent.agentId)) : undefined,
      ),
    )
    .orderBy(artifacts.id)
    .limit(MAX_ITEMS + 1);
  for (const row of rows) {
    const path = row.folderId ? paths.get(row.folderId) : root ? undefined : [];
    if (!path || (await heldFile(db, row.artifactId))) continue;
    files.push({ artifactId: row.artifactId, version: row.version, title: row.title, path });
  }
  // Never offer the first part of an oversized selection as a publishable snapshot.
  return { title: root?.name ?? "Drive", live: null, files: files.length > MAX_ITEMS ? null : files };
}

async function inspect(deps: PublicLinkDeps, userId: string, orgId: string, target: DriveLinkTarget, agent?: Agent) {
  const selection = await selectFiles(deps, userId, orgId, target, agent);
  const [existing] = await deps.db
    .select()
    .from(links)
    .where(and(eq(links.orgId, orgId), targetOf(target), or(unexpired(), isNotNull(links.endedAt))));
  const ended = endedView(existing);
  const link = existing && !ended ? linkView(deps, existing) : null;
  const snapshot = sha256(
    JSON.stringify([orgId, target.artifactId ?? null, target.folderId ?? null, selection, link?.id, link?.expiresAt]),
  );
  return { selection, link, ended, snapshot };
}

/** The signed-in sharing control or a one-off approval sees the size and exact revision it would publish. */
export async function inspectDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  target: DriveLinkTarget,
  agent?: Agent,
) {
  const { selection, link, ended, snapshot } = await inspect(deps, userId, orgId, target, agent);
  if (!selection.files) {
    // A person can still copy, renew or revoke the existing link after the Drive grows.
    if (!link || agent) throw tooManyFiles();
    const count = await deps.db.$count(items, and(eq(items.orgId, orgId), eq(items.linkId, link.id)));
    return { title: selection.title, count, link, ended, snapshot };
  }
  return { title: selection.title, count: selection.files.length, link, ended, snapshot };
}

/** A new address replaces the old one atomically. The preview binds all selected versions, including an
 * individual live file's head, so an approval can never silently publish different material. */
export async function createDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  input: DriveLinkTarget & { minutes: DriveLinkMinutes; snapshot: string },
  agent?: Agent,
) {
  const expiresAt = linkExpiry(input.minutes);
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    const scope = input.artifactId ?? input.folderId ?? "drive";
    await lockFileLink(tx, orgId, scope);
    const current = { ...deps, db };
    const { selection, snapshot, ended } = await inspect(current, userId, orgId, input, agent);
    if (ended) throw new PublicLinkEndedError(ended);
    if (!selection.files) throw tooManyFiles();
    if (input.snapshot !== snapshot)
      throw new ConflictError("The selection changed. Review it again.", "drive.link_changed");
    if (!selection.files.length) throw new ValidationError("No files to share", "drive.link_empty");
    const single = selection.files[0];
    if (input.artifactId && single && selection.live !== null) {
      const [locked] = await tx
        .select({ head: liveDocs.headSeq })
        .from(liveDocs)
        .where(and(eq(liveDocs.orgId, orgId), eq(liveDocs.artifactId, input.artifactId)))
        .for("update");
      if (locked?.head !== selection.live) throw new ConflictError("File changed", "drive.link_changed");
      single.version = (await writeCheckpoint(current, orgId, input.artifactId)) ?? single.version;
    }
    await tx.delete(links).where(and(eq(links.orgId, orgId), targetOf(input)));
    const id = crypto.randomUUID();
    const tokenHash = sha256(driveLinkToken(deps.secret, id));
    const [link] = await tx
      .insert(links)
      .values({
        id,
        orgId,
        tokenHash,
        createdBy: userId,
        artifactId: input.artifactId,
        folderId: input.folderId,
        expiresAt,
      })
      .returning();
    if (!link) throw new Error("Public link insert failed");
    for (let i = 0; i < selection.files.length; i += 500) {
      await tx.insert(items).values(selection.files.slice(i, i + 500).map((item) => ({ ...item, linkId: id, orgId })));
    }
    await recordAudit(tx, {
      orgId,
      actor: agent ? { type: "agent", id: agent.agentId } : { type: "person", id: userId },
      action: "drive.link_created",
      target: { type: "drive_link", id },
      details: {
        count: selection.files.length,
        minutes: input.minutes,
        artifactId: input.artifactId,
        folderId: input.folderId,
      },
      ...(agent ? { runId: agent.runId, channelId: agent.channelId, onBehalfOfUserId: userId } : {}),
    });
    const view = linkView(deps, link);
    if (!view) throw new Error("Cannot recover the newly created link");
    // Use the same pinned version and media allowlist the recipient will see, even after another upload.
    if (agent && link.artifactId) {
      const { rows } = await resolve(current, driveLinkToken(deps.secret, id));
      const row = rows[0];
      if (!row) throw missing();
      return { ...view, directUrl: new URL(directName(media(row)), view.viewUrl).href };
    }
    return { ...view, directUrl: undefined };
  });
}

/** Extending or shortening keeps the same address and saved contents. An expired address cannot be revived. */
export async function changeDriveLink(
  deps: PublicLinkDeps,
  userId: string,
  orgId: string,
  id: string,
  minutes: DriveLinkMinutes | null,
) {
  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as Database;
    const where = and(eq(links.orgId, orgId), eq(links.id, id), unexpired());
    const [link] = await tx.select().from(links).where(where).for("update");
    if (!link) throw missing();
    await authorize({ ...deps, db }, userId, orgId, link);
    const ended = endedView(link);
    if (ended) throw new PublicLinkEndedError(ended);
    const [changed] =
      minutes === null
        ? await tx.delete(links).where(where).returning()
        : await tx
            .update(links)
            .set({ expiresAt: linkExpiry(minutes) })
            .where(where)
            .returning();
    if (!changed) throw missing();
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: userId },
      action: minutes === null ? "drive.link_revoked" : "drive.link_updated",
      target: { type: "drive_link", id },
      details: { minutes },
    });
    return minutes === null ? null : linkView(deps, changed);
  });
}

/** Direct media only. All active content and other uploads remain attachments. */
const DIRECT_MEDIA = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/mp4", "m4a"],
  ["audio/ogg", "ogg"],
]);
const directName = (type: string | null) => (type ? `file.${DIRECT_MEDIA.get(type)}` : "file");
const itemKey = (id: string) => Buffer.from(id.replaceAll("-", ""), "hex").toString("base64url");

/** Recheck the author, their access, the link lifetime and each file at every request, including range requests. */
async function resolve(deps: PublicLinkDeps, token: string, key?: string) {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw missing();
  const [link] = await deps.db
    .select()
    .from(links)
    .where(and(eq(links.tokenHash, sha256(token)), isNull(links.endedAt), unexpired()));
  if (!link || driveLinkToken(deps.secret, link.id) !== token) throw missing();
  const { orgId, createdBy } = link;
  await authorize(deps, createdBy, orgId, link);
  if (key && !/^[A-Za-z0-9_-]{22}$/.test(key)) throw missing();
  const id = key ? Buffer.from(key, "base64url").toString("hex") : null;
  const folders = link.folderId ? await driveFolderTreeIds(deps.db, orgId, link.folderId) : null;
  const found = await deps.db
    .select({
      id: items.id,
      artifactId: items.artifactId,
      version: items.version,
      title: items.title,
      path: items.path,
      kind: artifacts.kind,
      name: artifactVersions.fileName,
      contentType: artifactVersions.contentType,
      size: artifactVersions.size,
    })
    .from(items)
    .innerJoin(artifacts, eq(artifacts.id, items.artifactId))
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, items.artifactId), eq(artifactVersions.version, items.version)),
    )
    .where(
      and(
        eq(items.linkId, link.id),
        eq(items.orgId, orgId),
        eq(artifactVersions.orgId, orgId),
        active(orgId),
        link.artifactId ? eq(items.artifactId, link.artifactId) : shared,
        folders ? inArray(artifacts.folderId, folders) : undefined,
        id ? eq(items.id, id) : undefined,
      ),
    )
    .orderBy(items.path, items.title, items.id);
  const rows: typeof found = [];
  for (const row of found) if (!(await heldFile(deps.db, row.artifactId))) rows.push(row);
  if (!rows.length || (key && rows.some((row) => itemKey(row.id) !== key))) throw missing();
  return { link, rows };
}

type Entry = Awaited<ReturnType<typeof resolve>>["rows"][number];
const media = (r: Entry) => {
  const type = fileContentType(r.name ?? "", r.contentType);
  return r.kind === "file" && DIRECT_MEDIA.has(type) ? type : null;
};
const previewable = (r: Entry) =>
  ["table", "document", "spreadsheet", "diff", "diagram"].includes(r.kind) ||
  (r.kind === "file" &&
    r.size <= OFFICE_LIMITS.inputBytes &&
    (Boolean(officeFormatOf(r.name ?? "", r.contentType)) || isReadFile(r.name ?? "", r.contentType)));

/** This is the entire anonymous projection. No artifact ids, workspace, actors, channel or storage locations. */
export async function openPublicDrive(deps: PublicLinkDeps, token: string) {
  const { link, rows } = await resolve(deps, token);
  return {
    single: !!link.artifactId,
    expiresAt: link.expiresAt?.toISOString() ?? null,
    files: rows.map((r) => ({
      key: itemKey(r.id),
      title: r.title,
      path: r.path,
      name: r.name,
      kind: r.kind,
      size: r.size,
      media: media(r),
      preview: previewable(r),
    })),
  };
}

export async function publicDriveContent(
  deps: PublicLinkDeps,
  token: string,
  target?: { key: string } | { filename: string },
  inViewer = false,
) {
  const { link, rows } = await resolve(deps, token, target && "key" in target ? target.key : undefined);
  const row = rows[0];
  if (!row) throw missing();
  const inline = media(row);
  // An explicit file address never renders HTML or picks the first item of a collection.
  if (target && "filename" in target && (!link.artifactId || target.filename !== directName(inline))) throw missing();
  // Keep existing short addresses working for media consumers and the viewer.
  if ((inline && inViewer) || (!target && (!link.artifactId || !inline))) return null;
  const { createdBy, orgId } = link;
  const stored = await storedArtifactFile(deps, createdBy, orgId, row.artifactId, row.version);
  if (stored) return { stored, inline };
  const file = await artifactFile(deps, createdBy, orgId, row.artifactId, { version: row.version });
  return { file, inline: null };
}

export async function publicDrivePreview(deps: PublicLinkDeps, token: string, key: string) {
  const { link, rows } = await resolve(deps, token, key);
  const row = rows[0];
  if (!row || !previewable(row)) throw missing();
  const actor = person(link.createdBy);
  if (row.kind === "file") {
    const preview = await officePreview(deps, actor, link.orgId, row.artifactId, row.version);
    if (preview.kind !== "deck") return preview;
    // JSON carries no bytes, and an address of each picture would be one more to guard: they go inside.
    const media = Object.fromEntries(
      Object.entries(preview.deck.media).map(([name, { bytes, ...m }]) => [
        name,
        bytes ? { ...m, url: `data:${m.type};base64,${Buffer.from(bytes).toString("base64")}` } : m,
      ]),
    );
    return { ...preview, deck: { ...preview.deck, media } };
  }

  if (row.kind === "spreadsheet") {
    const doc = docOf(await liveSnapshotOf(deps, link.orgId, row.artifactId, row.version), []);
    const engine = new SheetEngine(doc);
    try {
      return { kind: "workbook" as const, workbook: spreadsheetToData(doc, engine) };
    } finally {
      engine.destroy();
      doc.destroy();
    }
  }
  const { content } = await getArtifact(deps, actor, link.orgId, row.artifactId, row.version);
  if (content.kind === "table") return { kind: "table" as const, columns: content.columns, rows: content.rows };
  if (content.kind === "document") return { kind: "text" as const, text: content.markdown };
  if (content.kind === "diff")
    return { kind: "text" as const, text: content.files.map((f) => `${f.path}\n${f.patch}`).join("\n\n") };
  if (content.kind === "diagram") return { kind: "text" as const, text: content.mermaid };
  throw missing();
}

const OPERATOR_LINK = {
  orgId: links.orgId,
  linkId: links.id,
  artifactId: sql<string>`${links.artifactId}`,
  createdByUserId: links.createdBy,
  createdAt: links.createdAt,
  endedAt: links.endedAt,
  reason: links.endedReason,
};

/**
 * For the operator API alone: whose link this is, in ids. An expired one answers until a cleanup a few hours later. By
 * its file's id, the link the file has now: the one reported may have been replaced since.
 */
export async function findPublicLink(db: Executor, link: string) {
  const code = driveLinkCode(link);
  const file = link.trim();
  if (!code && !UUID.test(file)) return null;
  const [row] = await db
    .select(OPERATOR_LINK)
    .from(links)
    .where(
      and(
        code ? eq(links.tokenHash, sha256(code)) : eq(links.artifactId, file),
        isNotNull(links.artifactId),
        isNull(links.folderId),
      ),
    );
  return row ?? null;
}

/**
 * Ends one public link, or undoes that (the operator API). Ended, it reads as a link that never was, and its file gets
 * no other. What changes goes into the workspace's audit log with the reason, setting it again doesn't. Null when there
 * is no such link.
 */
export async function setPublicLinkEnded(
  db: Database,
  link: string,
  change: { ended: boolean; reason: string | null },
) {
  return db.transaction(async (tx) => {
    const found = await findPublicLink(tx, link);
    if (!found) return null;
    await lockFileLink(tx, found.orgId, found.artifactId);
    // Read again under the lock, by what was asked: a replacement, or whoever revoked it, may have come first.
    const now = await findPublicLink(tx, link);
    if (!now) return null;
    const theLink = eq(links.id, now.linkId);
    const [before] = await tx.select(OPERATOR_LINK).from(links).where(theLink).for("update");
    if (!before) return null;
    const [after] = await tx
      .update(links)
      .set(
        change.ended
          ? { endedAt: sql`coalesce(${links.endedAt}, now())`, endedReason: change.reason }
          : { endedAt: null, endedReason: null },
      )
      .where(theLink)
      .returning(OPERATOR_LINK);
    if (!after) return null;
    if (!before.endedAt !== !after.endedAt || before.reason !== after.reason)
      await recordAudit(tx, {
        orgId: after.orgId,
        actor: { type: "system", id: null },
        action: after.endedAt ? "drive.link_ended" : "drive.link_restored",
        target: { type: "drive_link", id: after.linkId },
        details: { reason: change.reason, artifactId: after.artifactId },
      });
    return after;
  });
}

export const DRIVE_REPORT_REASONS = {
  deceptive: "It pretends to be someone else or asks for passwords",
  malware: "It is harmful software",
  illegal: "It shows something illegal",
  other: "Something else",
} as const;
export type DriveReportReason = keyof typeof DRIVE_REPORT_REASONS;
export const DRIVE_REPORT_DETAILS_MAX = 500;

/** The code in a public link: alone, or in any of its addresses, whichever name serves them. */
export const driveLinkCode = (link: string) =>
  /(?:^|\/(?:s|public-drive)\/)([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/.exec(link.trim())?.[1] ?? null;

/**
 * The link a code names, for a report. An expired one still counts: whoever saw it may report it later. One the
 * operator ended is to a visitor a link that never was.
 */
export async function reportedDriveLink(db: Database, code: string) {
  const [link] = await db
    .select()
    .from(links)
    .where(and(eq(links.tokenHash, sha256(code)), isNull(links.endedAt)));
  if (!link?.artifactId) throw missing();
  return { id: link.id, orgId: link.orgId, artifactId: link.artifactId, createdBy: link.createdBy };
}

/**
 * A visitor's report of a public link, as one email to whoever runs the server. The ids are the server's own and the
 * reporter never sees them. What they typed is inert in the email: an address in it is no link and matches nothing.
 * The job is no workspace's (`orgId` null), so nothing done to the reported one holds it back.
 */
export async function queueDriveReport(
  db: Database,
  input: {
    to: string;
    url: string;
    link: Awaited<ReturnType<typeof reportedDriveLink>>;
    reason: DriveReportReason;
    details?: string;
    email?: string;
    version: string;
  },
) {
  const { link } = input;
  const details = inertText(input.details ?? "", DRIVE_REPORT_DETAILS_MAX);
  await queueFeedback(db, {
    orgId: null,
    key: `drive-link:${crypto.randomUUID()}`,
    feedback: {
      to: input.to,
      subject: "Report of a public link",
      name: "A visitor",
      email: input.email ?? "",
      text: [DRIVE_REPORT_REASONS[input.reason], details].filter(Boolean).join("\n\n"),
      facts: [
        ["Link", input.url],
        ["Workspace", link.orgId],
        ["File", link.artifactId],
        ["Shared by", link.createdBy],
        ["Link id", link.id],
      ],
      version: input.version,
    },
  });
}
