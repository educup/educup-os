import { randomBytes } from "node:crypto";
import { and, type Database, eq, gt, inArray, isNull, or, schema } from "@agenteschat/db";
import { z } from "zod";
import { localReleases, releaseCommands } from "./app-releases";
import { recordAudit } from "./audit";
import { sha256 } from "./crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { assertActiveMembership, can, getMembership } from "./organizations";
import { zip } from "./zip";

const projects = schema.appProjects;
const drafts = schema.appDrafts;
const version = z.number().int().nonnegative();
const change = z
  .object({
    action: z.literal("save"),
    expected: version,
    content: z
      .string()
      .max(16000)
      .refine((s) => !s.includes("\0")),
  })
  .strict();
const restore = z.object({ action: z.literal("restore"), expected: version, checkpoint: version }).strict();
export const projectCommand = z.discriminatedUnion("action", [
  ...releaseCommands,
  z
    .object({
      action: z.literal("create"),
      projectId: z.uuid(),
      name: z.string().trim().min(1).max(80),
      template: z.enum(["website", "blank"]),
      editorRoleId: z.uuid().optional(),
    })
    .strict(),
  z.object({ action: z.enum(["open", "issue", "revoke", "export"]), projectId: z.uuid() }).strict(),
  change.extend({ projectId: z.uuid() }),
  restore.extend({ projectId: z.uuid() }),
]);
type Command = z.infer<typeof projectCommand>;

async function projectAccessScope(db: Database, userId: string, orgId: string) {
  const member = await getMembership(db, userId, orgId, { fresh: true });
  if (!member) throw new ForbiddenError();
  assertActiveMembership(member);
  return {
    create: can(member, "manage_connectors"),
    where: and(
      eq(projects.orgId, orgId),
      isNull(projects.archivedAt),
      or(eq(projects.ownerId, userId), inArray(projects.editorRoleId, member.roleIds)),
    ),
  };
}
export async function listAppProjects(db: Database, userId: string, orgId: string) {
  const { where } = await projectAccessScope(db, userId, orgId);
  return db
    .select({ id: projects.id, name: projects.name, template: projects.template })
    .from(projects)
    .where(where)
    .orderBy(projects.name, projects.id);
}

function portable(name: string, content: string) {
  const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const files: [string, string][] = [
    [
      "index.html",
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeText(name)}</title><main><h1>${escapeText(name)}</h1><pre>${escapeText(content)}</pre></main>`,
    ],
    ["app.yaml", JSON.stringify({ version: 1, name, audience: "personal", entry: "index.html", permissions: [] })],
    ["AGENTS.md", "Edit the static page. Keep secrets out of source. No workspace permissions are granted.\n"],
    [
      "README.md",
      "Open index.html locally. No build, package dependencies or host services are needed. Content is private until you share it.\n",
    ],
  ];
  return Buffer.from(zip(files)).toString("base64");
}

export async function runProjectCommand(
  db: Database,
  userId: string,
  orgId: string,
  input: Command,
  bearerHash?: string,
) {
  const command = projectCommand.parse(input);
  const { projectId } = command;
  return db.transaction(async (tx) => {
    const { create, where } = await projectAccessScope(tx, userId, orgId);
    if (bearerHash && !["open", "save", "restore"].includes(command.action)) throw new ForbiddenError();
    let changed = false;
    if (command.action === "create") {
      if (!create) throw new ForbiddenError();
      if (command.editorRoleId) {
        const roles = schema.orgRoles;
        const [role] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.id, command.editorRoleId), eq(roles.orgId, orgId), eq(roles.kind, "custom")));
        if (!role) throw new ValidationError("Unknown workspace role");
      }
      const inserted = await tx
        .insert(projects)
        .values({
          id: projectId,
          orgId,
          ownerId: userId,
          name: command.name,
          template: command.template,
          editorRoleId: command.editorRoleId,
        })
        .onConflictDoNothing()
        .returning({ id: projects.id });
      changed = inserted.length > 0;
    }
    const [project] = await tx
      .select()
      .from(projects)
      .where(and(where, eq(projects.id, projectId)))
      .for("base" in command ? "update" : "share");
    if (!project) throw new NotFoundError();
    if (
      command.action === "create" &&
      (project.ownerId !== userId ||
        project.name !== command.name ||
        project.template !== command.template ||
        project.editorRoleId !== (command.editorRoleId ?? null))
    )
      throw new ConflictError("Project id already used");
    const key = and(eq(drafts.orgId, orgId), eq(drafts.projectId, projectId), eq(drafts.userId, userId));
    if (!bearerHash)
      await tx
        .insert(drafts)
        .values({ orgId, projectId, userId, content: project.template === "website" ? project.name : "" })
        .onConflictDoNothing();
    const [draft] = await tx.select().from(drafts).where(key).for("update");
    if (!draft) throw new NotFoundError();
    if (bearerHash && (draft.tokenHash !== bearerHash || !draft.expiresAt || draft.expiresAt.getTime() <= Date.now()))
      throw new ForbiddenError();
    let token: string | undefined;
    if (command.action === "issue" || command.action === "revoke") {
      changed = true;
      token = command.action === "issue" ? `apd_${randomBytes(32).toString("hex")}` : undefined;
      await tx
        .update(drafts)
        .set({ tokenHash: token ? sha256(token) : null, expiresAt: token ? new Date(Date.now() + 900000) : null })
        .where(key);
    }
    if (command.action === "save" || command.action === "restore") {
      if (command.expected !== draft.revision)
        throw new ConflictError("Reopen the current revision", "version_conflict", { revision: draft.revision });
      const next =
        command.action === "save"
          ? command.content
          : draft.checkpoints.find((c) => c.revision === command.checkpoint)?.content;
      if (next === undefined) throw new NotFoundError();
      if (next !== draft.content) {
        draft.checkpoints = [{ revision: draft.revision, content: draft.content }, ...draft.checkpoints].slice(0, 10);
        draft.content = next;
        draft.revision++;
        changed = true;
        await tx
          .update(drafts)
          .set({ revision: draft.revision, content: next, checkpoints: draft.checkpoints, updatedAt: new Date() })
          .where(key);
      }
    }
    const release = bearerHash
      ? undefined
      : await localReleases(
          tx,
          orgId,
          projectId,
          userId,
          draft.revision,
          create && project.ownerId === userId,
          "base" in command ? command : undefined,
          () => portable(project.name, draft.content),
        );
    if (changed || "base" in command || command.action === "export")
      await recordAudit(tx, {
        orgId,
        actor: { type: "person", id: userId },
        action: `workspace_project.${command.action}`,
        target: { type: "workspace_project", id: projectId },
        details: {
          ...("base" in command
            ? {
                base: command.base,
                sequence: "sequence" in command ? command.sequence : release?.releases.at(-1)?.sequence,
              }
            : {}),
          revision: draft.revision,
          via: bearerHash ? "mcp" : "session",
        },
      });
    return {
      projectId,
      name: project.name,
      revision: draft.revision,
      content: draft.content,
      checkpoints: draft.checkpoints.map((c) => c.revision),
      token,
      ...release,
      archive: command.action === "export" ? portable(project.name, draft.content) : release?.archive,
    };
  });
}

export async function draftPrincipal(db: Database, authorization: string | undefined) {
  const token = /^Bearer (apd_[a-f0-9]{64})$/i.exec(authorization ?? "")?.[1];
  if (!token) return;
  const hash = sha256(token);
  const [row] = await db
    .select({ orgId: drafts.orgId, userId: drafts.userId, projectId: drafts.projectId })
    .from(drafts)
    .where(and(eq(drafts.tokenHash, hash), gt(drafts.expiresAt, new Date())));
  if (!row) return;
  const { where } = await projectAccessScope(db, row.userId, row.orgId);
  const [allowed] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(where, eq(projects.id, row.projectId)));
  if (allowed) return { ...row, hash };
}
