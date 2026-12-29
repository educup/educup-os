import { createHash, randomBytes } from "node:crypto";
import { and, type Executor, eq, gt, schema, sql } from "@agenteschat/db";
import { deskRights } from "@agenteschat/ui/support-access";
import { z } from "zod";
import type { ConnectorDeps } from "../connectors/connections";
import type { McpConnect } from "../connectors/mcp";
import { openSecret, type SealedSecret, sealSecret } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import type { NotificationDeps } from "../notifications";
import { assertActiveMembership, can, getMembership } from "../organizations";
import { workRefusal } from "../standing";
import type { SupportAccount } from "../support-inbox";
import { supportRecipient } from "../support-visibility";
import { serviceConfig } from "./service-clock";

export const {
  supportAccounts: accounts,
  supportInstallations: installs,
  supportOperators: operators,
  supportConversations: cases,
  supportWork: work,
  supportRecords: records,
  supportLinks: links,
  supportOperations: operations,
  supportChallenges: challenges,
  supportCredentials: credentials,
  supportReceipts: receipts,
} = schema;
export type SupportDeps = Pick<ConnectorDeps, "db" | "http" | "keyWrappers" | "publicUrl"> &
  Pick<NotificationDeps, "pubsub"> & {
    gateway?: Pick<import("../gateway").ModelGateway, "stream">;
    artifacts?: import("../artifacts").ArtifactDeps;
    panelConnect?: McpConnect;
    callerIdentity?: ReadonlyMap<string, string>;
    clientId?: string;
    clientSecret?: string;
  };
export type Member = { orgId: string; userId: string };
export type Actor = Member & SupportAccount;
export type Target = Actor & { externalId: string; version: number };
export type Installation = typeof installs.$inferSelect;
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const queue = z.string().regex(/^(?:unassigned|team:[a-zA-Z0-9_-]{1,128})$/);
export const short = z.string().trim().min(1).max(180);
export const region = z.enum(["us", "eu", "au"]);
export const grant = z.enum([
  "read",
  "chat",
  "contacts",
  "assist",
  "triage",
  "note",
  "reply",
  "tickets",
  "edit",
  "outbound",
  "bulk",
  "panels",
  "share",
]);
export type Grant = z.infer<typeof grant>;
export const mapping = z
  .object({
    userId: z.string().min(1).max(256),
    providerAdminId: id.nullable(),
    queueIds: z.array(queue).max(500),
    grants: z.array(grant).max(24),
    roleIds: z.array(z.string().min(1).max(128)).max(100).default([]),
    deskRole: z.enum(["operator", "supervisor"]).optional(),
    rights: z.array(z.enum(deskRights)).max(deskRights.length).optional(),
    panelActions: z.boolean().optional(),
    useSharedSender: z.boolean().default(false),
  })
  .strict();
export const settingsSchema = z
  .object({
    service: serviceConfig.optional(),
    mappings: z.array(mapping).max(500),
    writes: z.boolean().default(false),
    conversationActionsOnly: z.boolean().optional(),
    assistantId: z.uuid().nullish(),
    autoDraftFor: z.string().min(1).max(256).nullish(),
    draftDailyLimit: z.union([z.literal(60), z.literal(300)]).optional(),
    escalationChannels: z.array(z.uuid()).max(50).default([]),
    fields: z
      .array(z.enum(["email", "phone", "externalId", "attributes", "notes", "segments", "location"]))
      .max(7)
      .default([]),
    panels: z.array(z.uuid()).max(20).default([]),
    includeTickets: z.boolean().default(false),
    includeContacts: z.boolean().default(false),
    historyDays: z.number().int().min(0).max(3650).default(0),
  })
  .strict();
export type Settings = z.infer<typeof settingsSchema>;
export const hash = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
export const nonce = () => randomBytes(32).toString("base64url");
export function parse<T>(shape: z.ZodType<T>, input: unknown): T {
  const parsed = shape.safeParse(input);
  if (!parsed.success) throw new ValidationError("Check the Support fields and try again.");
  return parsed.data;
}
export const missing = () => new NotFoundError("Support item unavailable.");
export const stale = () => new ConflictError("Support changed. Refresh and review before continuing.");
export const accountKey = (s: SupportAccount) => ({ orgId: s.orgId, connectionId: s.connectionId });
export const scoped = (
  table:
    | typeof accounts
    | typeof installs
    | typeof operators
    | typeof cases
    | typeof schema.supportPanels
    | typeof work
    | typeof records
    | typeof schema.supportSearchPages
    | typeof links
    | typeof operations
    | typeof credentials
    | typeof receipts
    | typeof schema.supportReads,
  s: SupportAccount,
) => sql`(${table.orgId}=${s.orgId} and ${table.connectionId}=${s.connectionId})`;
export async function supportMember(db: Executor, s: Member, manage = false) {
  const m = await getMembership(db, s.userId, s.orgId, { fresh: true });
  if (!m || !can(m, "read") || (manage && !can(m, "manage_connectors"))) throw new ForbiddenError();
  assertActiveMembership(m);
  if (workRefusal(m.standing)) throw new ForbiddenError();
  return m;
}
export function managesDesk(entry: Installation, userId: string, roles: readonly string[]) {
  const { mappings } = parse(settingsSchema, entry.settings);
  if (!mappings.some((m) => m.deskRole)) return true;
  const policy = mappings.find((m) => m.userId === userId);
  return (
    policy?.deskRole === "supervisor" && (!policy.roleIds.length || policy.roleIds.some((id) => roles.includes(id)))
  );
}
export async function requireDeskManager(db: Executor, s: Actor, lock = false) {
  const membership = await supportMember(db, s, true);
  const entry = await installation(db, s, lock);
  if (!managesDesk(entry, s.userId, membership.roleIds)) throw new ForbiddenError();
  return entry;
}

export async function installation(db: Executor, s: SupportAccount, locked = false) {
  const q = db.select().from(installs).where(scoped(installs, s));
  const [entry] = await (locked ? q.for("update") : q);
  if (!entry) throw missing();
  return entry;
}

export async function authorizeSupport(db: Executor, s: Actor, permission: Grant = "read") {
  const m = await supportMember(db, s);
  const [r] = await db
    .select({ installation: installs, operator: operators })
    .from(installs)
    .innerJoin(accounts, scoped(accounts, s))
    .innerJoin(
      operators,
      and(eq(operators.orgId, s.orgId), eq(operators.connectionId, s.connectionId), eq(operators.userId, s.userId)),
    )
    .where(and(scoped(installs, s), eq(accounts.enabled, true), eq(accounts.provider, "intercom")));
  if (!r) throw missing();
  const settings = parse(settingsSchema, r.installation.settings);
  const policy = settings.mappings.find((p) => p.userId === s.userId);
  if (
    !policy ||
    !policy.grants.includes("read") ||
    !policy.grants.includes(permission) ||
    (policy.roleIds.length && !policy.roleIds.some((id) => m.roleIds.includes(id))) ||
    policy.providerAdminId !== r.operator.providerAdminId ||
    !policy.queueIds.length ||
    policy.queueIds.some((id) => !r.operator.queueIds.includes(id))
  )
    throw missing();
  return { ...r, settings, policy };
}
export async function authorizeCase(db: Executor, s: Target, permission: Grant = "read") {
  const current = await authorizeSupport(db, s, permission);
  const [item] = await db
    .select()
    .from(cases)
    .where(
      and(
        eq(cases.orgId, s.orgId),
        eq(cases.connectionId, s.connectionId),
        eq(cases.externalId, s.externalId),
        eq(cases.version, s.version),
        supportRecipient(
          sql`${s.orgId}`,
          sql`${s.userId}`,
          sql`${s.connectionId}`,
          sql`${s.externalId}`,
          sql`${String(s.version)}`,
        ),
      ),
    );
  if (!item || !current.policy.queueIds.includes(item.queueId)) throw missing();
  return { ...current, item };
}
export const credentialType = z.enum(["workspace", "personal", "hook"]);
type Kind = z.infer<typeof credentialType>;
const binding = (s: Actor, kind: Kind, admin: string) =>
  JSON.stringify(["support", s.orgId, s.connectionId, kind, s.userId, admin]);
export async function encrypted(deps: SupportDeps, s: Actor, kind: Kind, admin: string, value: string) {
  if (!deps.keyWrappers[0]) throw new ForbiddenError();
  return {
    ...accountKey(s),
    kind,
    userId: s.userId,
    senderId: admin,
    credential: await sealSecret(deps.keyWrappers[0], value, binding(s, kind, admin)),
  };
}
export async function readCredential(deps: SupportDeps, s: SupportAccount, kind: Kind, userId?: string) {
  if (kind === "personal" && !userId) throw missing();
  const rows = await deps.db
    .select()
    .from(credentials)
    .where(
      and(
        eq(credentials.orgId, s.orgId),
        eq(credentials.connectionId, s.connectionId),
        eq(credentials.kind, kind),
        userId ? eq(credentials.userId, userId) : undefined,
      ),
    )
    .limit(2);
  if (rows.length !== 1 || !rows[0]) throw missing();
  const row = rows[0];
  const token = await openSecret(deps.keyWrappers, row.credential as SealedSecret, binding(row, kind, row.senderId));
  return { token, senderId: row.senderId, version: row.updatedAt.getTime(), owner: row.userId };
}
export async function challenge(db: Executor, s: Member, purpose: string, data: unknown) {
  const token = nonce();
  await db.insert(challenges).values({
    orgId: s.orgId,
    userId: s.userId,
    purpose,
    hash: hash(token),
    data,
    expiresAt: new Date(Date.now() + 600_000),
  });
  return token;
}
export async function consume(db: Executor, s: Member, purpose: string, token: string) {
  const [r] = await db
    .delete(challenges)
    .where(
      and(
        eq(challenges.hash, hash(token)),
        eq(challenges.userId, s.userId),
        eq(challenges.orgId, s.orgId),
        eq(challenges.purpose, purpose),
        gt(challenges.expiresAt, new Date()),
      ),
    )
    .returning();
  if (!r) throw stale();
  return r.data;
}
