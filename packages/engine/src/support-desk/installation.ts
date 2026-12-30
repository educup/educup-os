import { and, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { supervisorRights } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { ForbiddenError, ValidationError } from "../errors";
import {
  type Actor,
  accountKey,
  accounts,
  authorizeSupport,
  cases,
  challenge,
  consume,
  credentials,
  encrypted,
  installation,
  installs,
  links,
  type Member,
  managesDesk,
  missing,
  operators,
  parse,
  readCredential,
  receipts,
  records,
  region,
  requireDeskManager,
  type Settings,
  type SupportDeps,
  scoped,
  settingsSchema,
  short,
  stale,
  supportMember,
  work,
} from "./policy";
import {
  type Directory,
  directory,
  directorySchema,
  ensureSender,
  exchange,
  identity,
  intercom,
  object,
  origin,
} from "./provider";
import { asClock, deadlines } from "./service-clock";

const auth = z.object({ region, connectionId: z.uuid().optional(), purpose: z.enum(["workspace", "personal"]) });
const secret = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .refine((x) => !/\s/.test(x));
const previewShape = z
  .object({ connectionId: z.uuid().optional(), region, token: secret, webhookSecret: secret.optional() })
  .strict();
const applyShape = z
  .object({
    connectionId: z.uuid(),
    revision: z.number().int().nonnegative(),
    label: short,
    settings: settingsSchema,
    retentionDays: z.number().int().min(1).max(3650),
    replySlaMinutes: z.number().int().min(1).max(43200).nullable(),
    enabled: z.boolean(),
  })
  .strict();
const accountRef = (s: Actor) =>
  and(eq(operators.orgId, s.orgId), eq(operators.connectionId, s.connectionId), eq(operators.userId, s.userId));
const grantAt = (s: Actor) =>
  and(
    eq(credentials.orgId, s.orgId),
    eq(credentials.connectionId, s.connectionId),
    eq(credentials.kind, "personal"),
    eq(credentials.userId, s.userId),
  );

export async function startOAuth(deps: SupportDeps, s: Member, input: unknown) {
  const data = parse(auth, input);
  await supportMember(deps.db, s, data.purpose === "workspace");
  if (!deps.clientId || !deps.clientSecret) throw new ForbiddenError("OAuth is not configured.");
  if (data.purpose === "personal") {
    if (!data.connectionId) throw missing();
    const { installation: entry } = await authorizeSupport(deps.db, { ...s, connectionId: data.connectionId });
    if (entry.region !== data.region) throw missing();
  }
  const state = await challenge(deps.db, s, "oauth", data);
  const query = new URLSearchParams({
    client_id: deps.clientId,
    state,
    redirect_uri: deps.publicUrl.replace(/\/$/, "") + "/api/app/support/oauth/callback",
  });
  return { url: origin(data.region, true) + "/oauth?" + query };
}
export async function finishOAuth(deps: SupportDeps, userId: string, state: string, code: string) {
  const { challenges, hash } = await import("./policy");
  const [request] = await deps.db
    .select({ orgId: challenges.orgId })
    .from(challenges)
    .where(and(eq(challenges.hash, hash(state)), eq(challenges.userId, userId), eq(challenges.purpose, "oauth")));
  if (!request) throw missing();
  const s = { userId, orgId: request.orgId };
  const data = parse(auth, await consume(deps.db, s, "oauth", state));
  await supportMember(deps.db, s, data.purpose === "workspace");
  const token = await exchange(deps, code);
  if (data.purpose === "workspace")
    return configureAccount(deps, s, {
      region: data.region,
      token,
      connectionId: data.connectionId,
      webhookSecret: deps.clientSecret,
    });
  if (!data.connectionId) throw missing();
  return connectPersonal(deps, { ...s, connectionId: data.connectionId }, token);
}
export async function connectPersonal(deps: SupportDeps, s: Actor, raw: unknown) {
  const token = parse(secret, raw);
  const { installation: entry, policy } = await authorizeSupport(deps.db, s);
  const me = await identity(intercom(deps, parse(region, entry.region), token), entry.appId);
  ensureSender(me, policy.providerAdminId);
  const value = await encrypted(deps, s, "personal", me.id, token);
  await deps.db.transaction(async (tx) => {
    if ((await installation(tx, s, true)).revision !== entry.revision) throw stale();
    await authorizeSupport(tx, s);
    await tx.delete(credentials).where(grantAt(s));
    await tx.insert(credentials).values(value);
  });
  return { connectionId: s.connectionId, personal: true, sender: me.name ?? me.id };
}
export async function disconnectPersonal(deps: SupportDeps, s: Actor) {
  await supportMember(deps.db, s);
  await deps.db.delete(credentials).where(grantAt(s));
  return { personal: false };
}
/** Connecting stores a disabled installation after identity/directory discovery. Only a
 * separate, expiring preview can enable indexing or alter a workspace's access policy. */
export async function configureAccount(deps: SupportDeps, s: Member, input: unknown) {
  const options = parse(previewShape, input);
  await supportMember(deps.db, s, true);
  const info = await directory(intercom(deps, options.region, options.token));
  const key = { ...s, connectionId: options.connectionId ?? crypto.randomUUID() };
  const grants = [await encrypted(deps, key, "workspace", info.me.id, options.token)];
  if (options.webhookSecret) grants.push(await encrypted(deps, key, "hook", info.me.id, options.webhookSecret));
  const newEntry = {
    ...accountKey(key),
    appId: info.me.app.id_code,
    region: options.region,
    label: info.me.app.name,
    installedBy: s.userId,
    directory: info,
    settings: parse(settingsSchema, { mappings: [] }),
  };
  await deps.db.transaction(async (tx) => {
    await supportMember(tx, s, true);
    if (options.connectionId) {
      const previous = await requireDeskManager(tx, key, true);
      if (previous.region !== newEntry.region || previous.appId !== newEntry.appId)
        throw new ForbiddenError("Reconnect the same Intercom workspace.");
      await tx.update(accounts).set({ enabled: false }).where(scoped(accounts, key));
      await tx
        .update(installs)
        .set({
          directory: info,
          installedBy: s.userId,
          errorCode: null,
          failures: 0,
          revision: previous.revision + 1,
          lease: null,
          leaseUntil: null,
          nextAttempt: null,
          updatedAt: new Date(),
        })
        .where(scoped(installs, key));
      await tx
        .delete(credentials)
        .where(
          and(
            eq(credentials.orgId, key.orgId),
            eq(credentials.connectionId, key.connectionId),
            ne(credentials.kind, "personal"),
          ),
        );
    } else {
      await tx.insert(accounts).values({ ...accountKey(key), provider: "intercom" });
      const [created] = await tx.insert(installs).values(newEntry).onConflictDoNothing().returning();
      if (!created) throw stale();
    }
    await tx.insert(credentials).values(grants);
  });
  return { connectionId: key.connectionId, enabled: false, directory: info };
}

function validate(settings: Settings, dir: Directory, retentionDays: number, userId: string) {
  if (
    settings.autoDraftFor &&
    (settings.autoDraftFor !== userId ||
      !settings.assistantId ||
      !settings.mappings.some((m) => m.userId === userId && m.grants.includes("assist")))
  )
    throw new ValidationError(
      "Choose an assistant and grant yourself access to suggestions before enabling automatic drafts.",
    );
  if (
    settings.service &&
    (!settings.mappings.every((m) => m.deskRole) ||
      !settings.mappings.some((m) => m.deskRole === "supervisor" && m.userId === userId))
  )
    throw new ValidationError("Service routing requires an operator profile for every member.");
  if (settings.historyDays > retentionDays)
    throw new ValidationError("Retention must cover the selected import window.");
  if (
    settings.mappings.some((m) => m.deskRole) &&
    (!settings.mappings.every((m) => m.deskRole) ||
      !settings.mappings.some((m) => m.deskRole === "supervisor" && m.userId === userId))
  ) {
    throw new ValidationError("Assign a profile to each operator and keep yourself as a supervisor.");
  }
  const users = new Set<string>(),
    adminIds = new Set<string>();
  const teams = new Set(["unassigned", ...dir.teams.map((t) => "team:" + t.id)]);
  for (const m of settings.mappings) {
    if (
      users.has(m.userId) ||
      m.queueIds.some((q) => !teams.has(q)) ||
      !m.grants.includes("read") ||
      !m.queueIds.length
    )
      throw new ValidationError("Check each operator and queue mapping.");
    if (
      (!m.deskRole && m.rights) ||
      (m.deskRole === "operator" && (m.grants.includes("bulk") || supervisorRights.some((r) => m.rights?.includes(r))))
    ) {
      throw new ValidationError("Check the support profile and individual permissions.");
    }
    users.add(m.userId);
    if (m.providerAdminId) {
      if (adminIds.has(m.providerAdminId) || !dir.admins.some((a) => a.id === m.providerAdminId))
        throw new ValidationError("Choose a distinct verified Intercom teammate.");
      adminIds.add(m.providerAdminId);
    }
    if (m.useSharedSender && dir.me.has_inbox_seat !== true)
      throw new ValidationError("The workspace sender has no confirmed inbox seat.");
    if (
      !m.useSharedSender &&
      !m.providerAdminId &&
      m.grants.some((g) => ["triage", "reply", "note", "edit", "tickets", "outbound"].includes(g))
    )
      throw new ValidationError("Choose a sender before allowing provider actions.");
  }
}
export async function previewPolicy(deps: SupportDeps, s: Member, input: unknown) {
  await supportMember(deps.db, s, true);
  const data = parse(applyShape, input);
  const key = { ...s, connectionId: data.connectionId };
  const entry = await requireDeskManager(deps.db, key);
  if (entry.revision !== data.revision) throw stale();
  const credential = await readCredential(deps, key, "workspace");
  const api = intercom(deps, parse(region, entry.region), credential.token);
  // A paused installation can always be paused or revoked while Intercom is unavailable.
  const dir = data.enabled ? await directory(api, entry.appId) : parse(directorySchema, entry.directory);
  if (data.settings.service) {
    const old = parse(settingsSchema, entry.settings);
    data.settings.service.since = old.service?.since ?? Date.now();
    data.replySlaMinutes = data.settings.service.first;
  }
  validate(data.settings, dir, data.retentionDays, s.userId);
  if (data.enabled && !data.settings.mappings.length) throw new ValidationError("Map at least one operator.");
  const since = new Date(Date.now() - data.settings.historyDays * 86_400_000);
  let estimated: number | null = null;
  if (data.enabled && data.settings.historyDays) {
    const summary = object(
      await api("/conversations/search", {
        body: {
          query: { field: "updated_at", operator: ">", value: Math.floor(since.getTime() / 1000) },
          pagination: { per_page: 1 },
        },
      }),
    );
    estimated = typeof summary.total_count === "number" ? summary.total_count : null;
  }
  await supportMember(deps.db, s, true);
  const token = await challenge(deps.db, s, "apply", { data, dir, since: since.toISOString() });
  return { token, since, estimated, workspace: dir.me.app.name, sender: dir.me.name ?? dir.me.id, policy: data };
}
// Routing and escalation destinations affect the human workflow, never the
// assistant input. Company names are fetched on demand only, not projected into it.
// Keep new settings in the consent comparison unless that is established explicitly.
function draftScope(settings: Settings) {
  return JSON.stringify({
    ...settings,
    fields: settings.fields.filter((k) => k !== "companies"),
    escalationChannels: undefined,
    service: undefined,
    writes: undefined,
    conversationActionsOnly: undefined,
    draftDailyLimit: undefined,
    mappings: settings.mappings.map((m) => ({
      ...m,
      deskRole: undefined,
      rights: undefined,
      grants: m.grants.filter((g) => !["triage", "reply", "note", "bulk", "edit", "outbound", "share"].includes(g)),
    })),
  });
}

export async function applyPolicy(deps: SupportDeps, s: Member, token: string) {
  return deps.db.transaction(async (tx) => {
    await supportMember(tx, s, true);
    const raw = await consume(tx, s, "apply", token);
    const { data, dir, since } = parse(
      z.object({ data: applyShape, dir: directorySchema, since: z.iso.datetime() }),
      raw,
    );
    const key = { ...s, connectionId: data.connectionId };
    const entry = await requireDeskManager(tx, key, true);
    if (entry.revision !== data.revision) throw stale();
    validate(data.settings, dir, data.retentionDays, s.userId);
    const members = data.settings.mappings.map((m) => m.userId);
    if (members.length) {
      const rows = await tx
        .select({ userId: schema.organizationMembers.userId })
        .from(schema.organizationMembers)
        .where(and(eq(schema.organizationMembers.orgId, s.orgId), inArray(schema.organizationMembers.userId, members)));
      if (rows.length !== members.length) throw stale();
    }
    const next = data.settings;
    const old = parse(settingsSchema, entry.settings);
    // Enabling a policy must not route old conversations or alert on old deadlines.
    if (!old.service !== !next.service) {
      await tx
        .update(cases)
        .set({
          ownerId: null,
          ownerSince: null,
          // Switching the clock does not add a message. The policy revision
          // invalidates cached reads and confirmations without making existing
          // cases unread or detaching a paid suggestion. Removing a real owner
          // does invalidate the ownership version.
          serviceClock: null,
          version: sql`case when ${cases.ownerId} is null then ${cases.version} else ${cases.version}+1 end`,
          slaDueAt: null,
          slaSentAt: null,
          resolutionDueAt: null,
          resolutionSentAt: null,
        })
        .where(
          and(
            scoped(cases, key),
            sql`(${cases.ownerId} is not null or ${cases.serviceClock} is not null or ${cases.slaDueAt} is not null)`,
          ),
        );
    } else if (next.service && JSON.stringify(old.service) !== JSON.stringify(next.service)) {
      const current = await tx
        .select()
        .from(cases)
        .where(and(scoped(cases, key), eq(cases.state, "open"), sql`${cases.serviceClock} is not null`));
      for (const row of current)
        await tx
          .update(cases)
          .set(deadlines(asClock(row.serviceClock), next.service))
          .where(and(scoped(cases, key), eq(cases.externalId, row.externalId)));
    }
    if (next.service) {
      for (const prior of old.mappings) {
        const permitted = next.mappings.find(
          (m) => m.userId === prior.userId && m.grants.includes("reply") && m.grants.includes("read"),
        );
        await tx
          .update(cases)
          .set({ ownerId: null, ownerSince: null, version: sql`${cases.version}+1` })
          .where(
            and(
              scoped(cases, key),
              eq(cases.ownerId, prior.userId),
              permitted
                ? sql`not (${cases.queueId}=any(array[${sql.join(
                    permitted.queueIds.map((q) => sql`${q}`),
                    sql`,`,
                  )}]::text[]))`
                : undefined,
            ),
          );
      }
    }
    if (old.autoDraftFor) {
      const suggestions = and(scoped(work, key), eq(work.kind, "suggestion"));
      const sameScope =
        data.enabled && entry.retentionDays === data.retentionDays && draftScope(old) === draftScope(next);
      if (sameScope) {
        // Only the worker may publish a paid answer again, after rereading the case and
        // checking its digest. A claim or a failed/limited job must never be replayed.
        await tx
          .update(work)
          .set({
            data: sql`${work.data} || jsonb_build_object('revision', ${entry.revision + 1}::int, 'state', 'queued')`,
          })
          .where(
            and(
              suggestions,
              eq(work.userId, old.autoDraftFor),
              sql`${work.expiresAt} > now() and ${work.data}->>'revision'=${String(entry.revision)}
                and (${work.data}->>'state'='queued'
                  or (${work.data}->>'state'='ready' and ${work.data}->'candidate'->>'fingerprint' is not null))`,
            ),
          );
        // Keep the message key until expiry. A delayed webhook must not recreate a
        // charged, rejected or in-flight job, even if the provider clock is ahead.
        await tx
          .update(work)
          .set({ data: { state: "skipped" } })
          .where(
            and(
              suggestions,
              sql`${work.data}->>'state' in ('started','queued','ready')
                and ${work.data}->>'revision' is distinct from ${String(entry.revision + 1)}`,
            ),
          );
      } else await tx.delete(work).where(suggestions);
    }
    const reset =
      !entry.startedAt ||
      next.historyDays !== old.historyDays ||
      next.includeTickets !== old.includeTickets ||
      next.includeContacts !== old.includeContacts;
    // A removed contact field must immediately disappear from derived search as well
    // as from direct reads. The next reconciliation reindexes only linked contacts.
    if (!next.includeContacts || old.fields.some((k) => !next.fields.includes(k))) {
      await tx.delete(records).where(and(scoped(records, key), eq(records.kind, "contact")));
      await tx.delete(receipts).where(and(scoped(receipts, key), eq(receipts.subject, "contact")));
    }
    if (!next.includeTickets && old.includeTickets) {
      await tx.delete(records).where(and(scoped(records, key), eq(records.kind, "ticket")));
      await tx.delete(receipts).where(and(scoped(receipts, key), eq(receipts.subject, "ticket")));
      await tx.delete(cases).where(and(scoped(cases, key), sql`starts_with(${cases.externalId},'ticket:')`));
      await tx
        .delete(links)
        .where(
          and(
            scoped(links, key),
            sql`starts_with(${links.externalId},'ticket:')`,
            inArray(links.kind, ["ticket", "contact", "conversation"]),
          ),
        );
    }
    const preserve = new Set(members);
    for (const previous of old.mappings) {
      const actor = { ...key, userId: previous.userId };
      const current = next.mappings.find((m) => m.userId === previous.userId);
      if (!preserve.has(previous.userId) || current?.providerAdminId !== previous.providerAdminId) {
        await tx.delete(credentials).where(grantAt(actor));
        await tx.delete(operators).where(accountRef(actor));
      }
    }
    for (const m of next.mappings) {
      await tx
        .insert(operators)
        .values({ ...accountKey(key), userId: m.userId, providerAdminId: m.providerAdminId, queueIds: m.queueIds })
        .onConflictDoUpdate({
          target: [operators.orgId, operators.connectionId, operators.userId],
          set: { queueIds: m.queueIds, providerAdminId: m.providerAdminId },
        });
    }
    await tx
      .update(accounts)
      .set({
        enabled: data.enabled,
        replySlaMinutes: data.replySlaMinutes,
        generation: sql`${accounts.generation}+1`,
        ...(reset ? { cursor: null, complete: false } : {}),
      })
      .where(scoped(accounts, key));
    const now = new Date();
    await tx
      .update(installs)
      .set({
        label: data.label,
        settings: next,
        retentionDays: data.retentionDays,
        directory: dir,
        revision: entry.revision + 1,
        lease: null,
        leaseUntil: null,
        nextAttempt: data.enabled ? now : null,
        failures: 0,
        errorCode: null,
        updatedAt: now,
        ...(reset ? { startedAt: new Date(since), windowEnd: null, watermark: null } : {}),
      })
      .where(scoped(installs, key));
    return { enabled: data.enabled, revision: entry.revision + 1 };
  });
}
export async function removeAccount(deps: SupportDeps, s: Actor, revision: number) {
  await deps.db.transaction(async (tx) => {
    await supportMember(tx, s, true);
    const entry = await requireDeskManager(tx, s, true);
    if (entry.revision !== revision) throw stale();
    await tx.delete(accounts).where(scoped(accounts, s));
  });
  return { removed: true };
}
export async function listAccounts(deps: SupportDeps, s: Member) {
  const m = await supportMember(deps.db, s);
  const canManage = m.permissions.has("manage_connectors");
  const rows = await deps.db
    .select({
      entry: installs,
      enabled: accounts.enabled,
      complete: accounts.complete,
      replySlaMinutes: accounts.replySlaMinutes,
    })
    .from(installs)
    .innerJoin(accounts, and(eq(accounts.orgId, installs.orgId), eq(accounts.connectionId, installs.connectionId)))
    .where(eq(installs.orgId, s.orgId));
  const items = [];
  for (const { entry, enabled, complete, replySlaMinutes } of rows) {
    const manage = canManage && managesDesk(entry, s.userId, m.roleIds);
    const actor = { ...s, connectionId: entry.connectionId };
    const access = await authorizeSupport(deps.db, actor).catch((e) => {
      if (e instanceof Error && e.name === "NotFoundError") return null;
      throw e;
    });
    if (!access && !manage) continue;
    const dir = parse(directorySchema, entry.directory);
    const [personal] = await deps.db.select({ senderId: credentials.senderId }).from(credentials).where(grantAt(actor));
    const shared = access?.policy.useSharedSender === true;
    const sender = shared
      ? dir.me
      : dir.admins.find((a) => a.id === personal?.senderId && a.id === access?.policy.providerAdminId);
    const policy = access?.policy;
    const settings = parse(settingsSchema, entry.settings);
    items.push({
      connectionId: entry.connectionId,
      label: entry.label,
      region: entry.region,
      appId: entry.appId,
      revision: entry.revision,
      enabled,
      complete,
      lastSuccess: entry.lastSuccess,
      nextAttempt: entry.nextAttempt,
      errorCode: entry.errorCode,
      policy,
      personal: !!personal,
      service: policy ? settings.service : undefined,
      dataFields: policy?.grants.includes("contacts") && settings.includeContacts ? settings.fields : [],
      historyDays: settings.historyDays,
      canWrite: !!access && !!sender && settings.writes,
      includeTickets: !!policy?.grants.includes("tickets") && settings.includeTickets,
      includeContacts: !!policy?.grants.includes("contacts") && settings.includeContacts,
      conversationActionsOnly: settings.conversationActionsOnly,
      sender: sender?.name ?? sender?.id ?? null,
      shared,
      ...(shared ? { sharedAdminId: dir.me.id } : {}),
      assistant: policy?.grants.includes("assist") && !!settings.assistantId,
      panels: policy?.grants.includes("panels") ? settings.panels : [],
      teams: dir.teams.filter((t) => manage || policy?.queueIds.includes("team:" + t.id)),
      admins: dir.admins.map((a) => ({ id: a.id, name: a.name })),
      ...(manage
        ? {
            admin: {
              settings,
              replySlaMinutes,
              retentionDays: entry.retentionDays,
              dir,
              webhook: deps.publicUrl.replace(/\/$/, "") + "/api/support/intercom/" + entry.connectionId,
            },
          }
        : {}),
    });
  }
  return {
    items,
    manage: canManage && (!rows.length || items.some((i) => i.admin)),
    oauth: !!deps.clientId && !!deps.clientSecret,
  };
}
