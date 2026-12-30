import { and, desc, eq, gt, inArray, or, sql } from "@agenteschat/db";
import { hasRight } from "@agenteschat/ui/support-access";
import { marksValid } from "@agenteschat/ui/support-writing";
import { z } from "zod";
import { ConflictError } from "../errors";
import { notify } from "../notifications";
import { suggestionFor } from "./drafts";
import {
  type Actor,
  accountKey,
  authorizeCase,
  authorizeSupport,
  cases,
  missing,
  parse,
  queue,
  type SupportDeps,
  scoped,
  short,
  stale,
  type Target,
  work,
} from "./policy";
import { committed } from "./projection";
import { filters } from "./queue";
import { marksSchema } from "./writing";

const mode = z.enum(["reply", "note", "chat"]);
// Personal presentation only. Folder members are references to views already
// visible to this operator, never a way to request another operator's data.
const sidebarKeys = z
  .array(
    z.enum([
      "mine",
      "sharedInbox",
      "mentions",
      "created",
      "all",
      "unassigned",
      "automation",
      "teams",
      "members",
      "views",
      "viewGroup",
    ]),
  )
  .max(16);
const sidebar = z
  .object({
    order: sidebarKeys,
    hidden: sidebarKeys,
    folders: z.array(z.object({ name: short, views: z.array(z.string().max(200)).max(200) }).strict()).max(12),
  })
  .strict()
  .refine((value) => value.folders.reduce((total, folder) => total + folder.views.length, 0) <= 200);
const preferences = z
  .object({
    nav: z.boolean(),
    details: z.boolean(),
    columns: z.array(z.number().int().min(140).max(750)).length(3),
    sections: z.array(z.string().max(40)).max(24),
    sectionsEdited: z.boolean().optional(),
    hidden: z.array(z.string().max(40)).max(24),
    sidebar: sidebar.optional(),
    shortcuts: z
      .partialRecord(
        z.enum([
          "previousConversation",
          "nextConversation",
          "reply",
          "note",
          "macros",
          "assistant",
          "draft",
          "search",
          "close",
          "snooze",
          "commands",
          "help",
        ]),
        z
          .string()
          .max(1)
          .regex(/^[A-Z?#]?$/),
      )
      .refine((map) => {
        const keys = Object.values(map).filter(Boolean);
        return new Set(keys).size === keys.length;
      })
      .optional(),
    signature: z.string().trim().max(500).optional(),
    table: z.boolean().optional(),
    events: z.boolean().optional(),
    collapseBots: z.boolean().optional(),
  })
  .strict();
const local = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("view"),
      key: z.uuid(),
      data: z.object({ name: short, filters, favorite: z.boolean(), audience: queue.optional() }).strict(),
      shared: z.boolean(),
    })
    .strict(),
  z.object({ kind: z.literal("preferences"), data: preferences }).strict(),
  z
    .object({
      kind: z.literal("template"),
      key: z.uuid(),
      data: z.object({ name: short, body: z.string().trim().min(1).max(12000), audience: queue }).strict(),
    })
    .strict(),
  z.object({ kind: z.literal("removeTemplate"), key: z.uuid() }).strict(),
  z.object({ kind: z.literal("removeView"), key: z.uuid() }).strict(),
]);
const effect = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("draft"),
      mode,
      text: z.string().max(25000),
      marks: marksSchema,
      previous: z.string().max(128).nullable(),
    })
    .strict()
    .refine((d) => !d.marks?.length || (d.mode === "note" && marksValid(d.text, d.marks))),
  z.object({ kind: z.literal("favorite"), active: z.boolean() }).strict(),
  z
    .object({
      kind: z.literal("chat"),
      id: z.uuid(),
      text: z.string().trim().min(1).max(25000),
      mentions: z.array(z.string().min(1).max(256)).max(25).default([]),
      parent: z.uuid().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("presence"), mode: z.enum(["view", "reply", "note", "chat", "leave"]) }).strict(),
  z.object({ kind: z.literal("pin"), id: z.uuid(), active: z.boolean() }).strict(),
]);
const primary = [work.orgId, work.connectionId, work.userId, work.externalId, work.kind, work.key] as const;
const identity = (s: Actor) => ({ ...accountKey(s), userId: s.userId });
const mine = (s: Actor, externalId: string, kind: string, key: string) =>
  and(
    scoped(work, s),
    eq(work.externalId, externalId),
    eq(work.userId, s.userId),
    eq(work.kind, kind),
    eq(work.key, key),
  );
export async function preferenceList(deps: SupportDeps, s: Actor) {
  const { installation, policy } = await authorizeSupport(deps.db, s);
  const list = await deps.db
    .select({ owner: work.userId, key: work.key, kind: work.kind, data: work.data, shared: work.shared })
    .from(work)
    .where(
      and(
        scoped(work, s),
        eq(work.externalId, ""),
        inArray(
          work.kind,
          hasRight(policy, "manageMacros") ? ["view", "preferences", "template"] : ["view", "preferences"],
        ),
        or(
          eq(work.userId, s.userId),
          and(
            eq(work.shared, true),
            eq(work.kind, "view"),
            or(sql`${work.data}->>'audience' is null`, inArray(sql`${work.data}->>'audience'`, policy.queueIds)),
          ),
        ),
      ),
    )
    .orderBy(desc(work.updatedAt))
    .limit(200);
  if ((await authorizeSupport(deps.db, s)).installation.revision !== installation.revision) throw stale();
  return list;
}
export async function savePreference(deps: SupportDeps, s: Actor, raw: unknown) {
  const value = parse(local, raw);
  const template = value.kind === "template" || value.kind === "removeTemplate";
  const shared = template || (value.kind === "view" && value.shared);
  await deps.db.transaction(async (tx) => {
    const { policy } = await authorizeSupport(tx, s, shared ? "share" : "read");
    if (template ? !hasRight(policy, "manageMacros") : shared && !hasRight(policy, "publishView")) throw missing();
    if (
      (value.kind === "template" || value.kind === "view") &&
      value.data.audience &&
      !policy.queueIds.includes(value.data.audience)
    )
      throw missing();
    if (value.kind === "removeTemplate") {
      await tx.delete(work).where(mine(s, "", "template", value.key));
      return;
    }
    if (value.kind === "removeView") {
      await tx.delete(work).where(mine(s, "", "view", value.key));
      return;
    }
    const change = { shared, updatedAt: new Date(), data: value.data };
    await tx
      .insert(work)
      .values({
        ...identity(s),
        externalId: "",
        kind: value.kind,
        key: value.kind === "preferences" ? "ui" : value.key,
        ...change,
      })
      .onConflictDoUpdate({ target: [...primary], set: change });
  });
  if (shared) await committed(deps, s);
  return { saved: true };
}

export async function localWork(deps: SupportDeps, s: Target, before?: string) {
  const current = await authorizeCase(deps.db, s);
  const shared = current.policy.grants.includes("chat");
  const key = and(scoped(work, s), eq(work.externalId, s.externalId));
  const own = await deps.db
    .select({ kind: work.kind, key: work.key, data: work.data, actor: work.userId, at: work.updatedAt })
    .from(work)
    .where(
      and(
        key,
        or(
          and(eq(work.userId, s.userId), inArray(work.kind, ["favorite", "draft", "pin"])),
          and(eq(work.kind, "presence"), gt(work.expiresAt, new Date())),
        ),
      ),
    )
    .orderBy(desc(work.updatedAt))
    .limit(150);
  const messages = shared
    ? await deps.db
        .select({ text: work.data, actor: work.userId, id: work.key, at: work.createdAt })
        .from(work)
        .where(
          and(
            key,
            eq(work.kind, "chat"),
            eq(work.shared, true),
            before ? sql`${work.createdAt}<${new Date(before)}` : undefined,
          ),
        )
        .orderBy(desc(work.createdAt), desc(work.key))
        .limit(101)
    : [];
  const suggestion =
    !before && current.policy.grants.includes("assist") && current.settings.autoDraftFor
      ? await suggestionFor(deps, s, current.settings.autoDraftFor)
      : null;
  const permission = await authorizeCase(deps.db, s);
  if (permission.installation.revision !== current.installation.revision) throw missing();
  return {
    own,
    suggestion,
    chat: messages.slice(0, 100).reverse(),
    before: messages.length > 100 ? (messages[99]?.at ?? null) : null,
  };
}

export async function updateWork(deps: SupportDeps, s: Target, input: unknown) {
  const a = parse(effect, input);
  const after: Array<(deps: SupportDeps) => Promise<void>> = [];
  const result = await deps.db.transaction(async (tx) => {
    // Keep concurrent drafts, chat IDs, and version checks consistent across tabs.
    const [item] = await tx
      .select()
      .from(cases)
      .where(and(scoped(cases, s), eq(cases.externalId, s.externalId), eq(cases.version, s.version)))
      .for("update");
    if (!item) throw stale();
    const access = await authorizeCase(
      tx,
      s,
      a.kind === "chat" || (a.kind === "draft" && a.mode === "chat") ? "chat" : "read",
    );
    const shared = a.kind === "chat" || a.kind === "presence";
    const key = a.kind === "draft" ? a.mode : a.kind === "chat" || a.kind === "pin" ? a.id : "current";
    const row = { ...identity(s), externalId: s.externalId, kind: a.kind, key };
    const byKey = mine(s, s.externalId, a.kind, key);
    const [previous] = await tx.select().from(work).where(byKey);
    if (a.kind === "draft" && a.previous !== ((previous?.data as { revision: string } | undefined)?.revision ?? null)) {
      if (previous && (previous.data as { text?: string }).text === a.text)
        return { saved: true, revision: (previous.data as { revision: string }).revision };
      throw new ConflictError("This draft was edited elsewhere. Recover your changes before replacing it.");
    }
    if (
      ((a.kind === "favorite" || a.kind === "pin") && !a.active) ||
      (a.kind === "presence" && a.mode === "leave") ||
      (a.kind === "draft" && !a.text)
    ) {
      await tx.delete(work).where(byKey);
      return { saved: true, revision: null };
    }
    const revision = crypto.randomUUID();
    const data =
      a.kind === "chat"
        ? { text: a.text, mentions: [...new Set(a.mentions)], parent: a.parent }
        : a.kind === "presence"
          ? { mode: a.mode }
          : a.kind === "draft"
            ? { text: a.text, revision, version: s.version, ...(a.marks?.length ? { marks: a.marks } : {}) }
            : { active: true };
    if (a.kind === "chat") {
      if (previous) {
        const prior = previous.data as { text: string; mentions: string[]; parent?: string };
        if (
          prior.text !== a.text ||
          prior.parent !== a.parent ||
          JSON.stringify(prior.mentions) !== JSON.stringify(data.mentions)
        )
          throw stale();
        return { saved: true, duplicate: true };
      }
      const [collision] = await tx
        .select()
        .from(work)
        .where(and(scoped(work, s), eq(work.externalId, s.externalId), eq(work.key, a.id), eq(work.kind, "chat")));
      if (collision) throw stale();
      if (a.parent) {
        const [parent] = await tx
          .select()
          .from(work)
          .where(
            and(
              scoped(work, s),
              eq(work.externalId, s.externalId),
              eq(work.key, a.parent),
              eq(work.kind, "chat"),
              eq(work.shared, true),
            ),
          );
        if (!parent) throw missing();
      }
      const mentions = [...new Set(a.mentions)].filter((user) => user !== s.userId);
      for (const userId of mentions) await authorizeCase(tx, { ...s, userId }, "chat");
      if (mentions.length)
        await notify(
          { db: tx, afterCommit: (fn) => after.push(fn) },
          {
            orgId: s.orgId,
            userIds: mentions,
            kind: "alert",
            groupKey: `support:mention:${s.connectionId}:${s.externalId}:${s.version}:${a.id}`,
            source: {
              label: "Support",
              supportConnection: s.connectionId,
              supportCase: s.externalId,
              supportVersion: s.version,
            },
            latest: { reason: "info" },
          },
        );
    }
    const change = {
      data,
      shared,
      updatedAt: new Date(),
      expiresAt:
        a.kind === "presence"
          ? new Date(Date.now() + 45000)
          : a.kind === "draft"
            ? new Date(Date.now() + access.installation.retentionDays * 86400000)
            : null,
    };
    await tx
      .insert(work)
      .values({ ...row, ...change })
      .onConflictDoUpdate({ target: [...primary], set: change });
    return { saved: true, revision: a.kind === "draft" ? revision : null };
  });
  await Promise.allSettled(after.map((fn) => fn(deps)));
  if (a.kind === "chat" || a.kind === "presence") await committed(deps, s, [], "support.work.changed");
  return result;
}
