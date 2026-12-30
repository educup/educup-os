import { and, desc, eq, inArray, lte, or, sql, type Transaction } from "@agenteschat/db";
import { hasRight, mayOperate } from "@agenteschat/ui/support-access";
import { z } from "zod";
import { ConflictError, ForbiddenError } from "../errors";
import { type Action, command, grantFor, type Intent, normalizedIntent, providerAction } from "./actions";
import { validateCatalog } from "./catalog";
import { isContactAction, isManaged, managedKinds } from "./managed-actions";
import { observeManaged } from "./managed-observe";
import { managedReview } from "./managed-review";
import { caseId, caseParts, itemPath, type Subject, stamp, subject } from "./normalize";
import { resolveAudience, sourceRecipients } from "./people";
import {
  type Actor,
  accountKey,
  authorizeCase,
  cases,
  challenge,
  consume,
  credentials,
  hash,
  installation,
  links,
  missing,
  operations,
  parse,
  readCredential,
  records,
  region,
  type SupportDeps,
  scoped,
  stale,
  type Target,
  work,
} from "./policy";
import { bindRecord, refreshRecord } from "./projection";
import {
  directorySchema,
  ensureSender,
  identity,
  intercom,
  keyOf,
  list,
  object,
  ProviderError,
  word,
} from "./provider";
import { formatted, plain } from "./writing";

type Receipt = typeof operations.$inferSelect;
const receipt = (r: Receipt) => ({
  id: r.id,
  action: r.action,
  externalId: r.externalId,
  state: r.state,
  senderId: r.senderId,
  providerId: r.providerId,
  reason: r.reason,
  updatedAt: r.updatedAt,
});
const op = (s: Actor, id: string) => and(scoped(operations, s), eq(operations.id, id));
const contactGrant = (a: Action) =>
  isContactAction(a) ||
  a.kind === "contact" ||
  a.kind === "contactTag" ||
  a.kind === "outbound" ||
  a.kind === "participant" ||
  a.kind === "merge";
const seen = (s: Actor, input: Intent) => ({ ...s, externalId: input.externalId, version: input.version });
const digest = (s: Actor, input: Intent, identity: string) =>
  hash(JSON.stringify([s.orgId, s.connectionId, input.externalId, input.version, input.action, input.bulk, identity]));
function allowed(policy: { grants: readonly string[] }, a: Action, bulk: boolean) {
  if (
    (a.kind === "contactNote" || a.kind === "companyNote" || a.kind === "profileNoteDelete") &&
    !policy.grants.includes("note")
  )
    throw new ForbiddenError();
  if ((bulk && !policy.grants.includes("bulk")) || (contactGrant(a) && !policy.grants.includes("contacts")))
    throw new ForbiddenError();
}
// Contact changes, new tickets and manual reconciliations can finish without
// changing Intercom's conversation version. Fence reviews against the last
// receipt too. Panel and escalation receipts have their own approval paths.
const providerActions = command.options.map((v) => v.shape.kind.value);
async function lastWrite(db: SupportDeps["db"] | Transaction, s: Target) {
  const [r] = await db
    .select({ id: operations.id })
    .from(operations)
    .where(
      and(
        scoped(operations, s),
        eq(operations.externalId, s.externalId),
        eq(operations.observedVersion, s.version),
        eq(operations.state, "done"),
        inArray(operations.action, providerActions),
      ),
    )
    .orderBy(desc(operations.createdAt), desc(operations.id))
    .limit(1);
  return r?.id ?? null;
}
// The contact embedded in a conversation can omit tags. Read the dedicated
// collection for both the confirmation and the postcondition.
async function tagsOf(api: ReturnType<typeof intercom>, id: string) {
  const raw = object(await api("/contacts/" + id + "/tags"));
  if (
    !Array.isArray(raw.data) ||
    object(raw.pages).next ||
    raw.has_more === true ||
    (typeof raw.total_count === "number" && raw.total_count > raw.data.length)
  )
    throw missing();
  return list(raw.data).map((t) => ({ id: keyOf(t.id), name: word(t.name) }));
}
async function prepare(deps: SupportDeps, s: Actor, input: Intent) {
  const a = input.action;
  const target = seen(s, input);
  const current = await authorizeCase(deps.db, target, grantFor(a));
  const { settings, policy, installation: entry } = current;
  if (!settings.writes) throw new ForbiddenError("Provider actions have not been enabled.");
  if (
    settings.conversationActionsOnly &&
    (input.bulk ||
      caseParts(input.externalId).kind !== "conversation" ||
      !["reply", "note", "assign", "snooze", "open", "close"].includes(a.kind))
  )
    throw new ForbiddenError("Only individual conversation replies, notes and routing are enabled.");
  if (
    !mayOperate(policy, a.kind, input.externalId.startsWith("ticket:")) ||
    (input.bulk && !hasRight(policy, "bulkEdit")) ||
    (a.kind === "outbound" && a.channel === "email" && !hasRight(policy, "startEmail")) ||
    (a.kind === "outbound" && (a.cc.length || a.bcc.length) && !hasRight(policy, "copies")) ||
    (a.kind === "contact" && policy.deskRole === "operator" && a.fields) ||
    (input.externalId.startsWith("ticket:") && !policy.grants.includes("tickets"))
  )
    throw new ForbiddenError();
  allowed(policy, a, input.bulk);
  const dir = parse(directorySchema, entry.directory);
  const shared = policy.useSharedSender;
  const type: "workspace" | "personal" = shared ? "workspace" : "personal";
  const auth = await readCredential(deps, s, type, shared ? undefined : s.userId);
  const api = intercom(deps, parse(region, entry.region), auth.token);
  const me = await identity(api, entry.appId);
  ensureSender(me, shared ? dir.me.id : policy.providerAdminId);
  if (me.id !== auth.senderId) throw stale();
  const raw = await api(itemPath(input.externalId), { preview: a.kind === "priority" });
  const item = subject(caseParts(input.externalId).kind, raw);
  if (caseId(item) !== input.externalId) throw missing();
  if (
    current.item.updatedAt.getTime() !== item.updated * 1000 ||
    current.item.queueId !== item.queueId ||
    current.item.assigneeId !== item.admin ||
    current.item.state !== item.state
  ) {
    await refreshRecord(deps, entry, item.kind, raw, true);
    throw stale();
  }
  const [cached] = await deps.db
    .select()
    .from(records)
    .where(bindRecord(s, item.kind, item.externalId));
  if (!cached || cached.deleted) throw missing();
  const stored = cached.data as Subject;
  if (
    (stored.partCount !== null && item.partCount !== null && stored.partCount !== item.partCount) ||
    stored.lastContact !== item.lastContact ||
    stored.channel !== item.channel ||
    stored.contacts.join(",") !== item.contacts.join(",")
  ) {
    await refreshRecord(deps, entry, item.kind, raw, true);
    throw stale();
  }
  const requestPreview = isManaged(a) ? providerAction(input, item, me.id, dir, settings) : null;
  const managed = isManaged(a) ? await managedReview(deps, s, api, current, item, raw, a) : null;
  const recipients = await resolveAudience(deps, s, api, current, item, a);
  let related: unknown = null;
  let destination: string | null = null;
  if (a.kind === "tag" || a.kind === "contactTag") {
    const tags = a.kind === "contactTag" ? await tagsOf(api, a.contact) : item.tags;
    const tag = tags.find((v) => v.id === a.id);
    if (a.kind === "contactTag" && !!tag !== a.remove) throw stale();
    if (a.remove) {
      if (!tag) throw stale();
      destination = tag.name;
    } else {
      const all = object(await api("/tags"));
      const def = list(all.data ?? all.tags).find((v) => keyOf(v.id) === a.id && v.archived !== true);
      if (!def || !word(def.name)) throw missing();
      destination = word(def.name);
    }
    if (a.kind === "contactTag") {
      const name = recipients.to[0]?.name;
      if (!name) throw missing();
      destination = name + " · " + destination;
    }
    related = [destination, !!tag];
  }
  if (a.kind === "link") {
    const [other] = await deps.db
      .select()
      .from(cases)
      .where(and(scoped(cases, s), eq(cases.externalId, "ticket:" + a.id)));
    if (!other) throw missing();
    await authorizeCase(deps.db, { ...s, externalId: other.externalId, version: other.version }, "tickets");
    const tracker = subject("ticket", await api("/tickets/" + a.id));
    if (tracker.externalId !== a.id || tracker.ticket?.category !== "Tracker" || tracker.queueId !== other.queueId)
      throw missing();
    related = stamp(tracker);
    destination = tracker.title;
  }
  const headers = sourceRecipients(raw, current);
  const teams = (dir.admins.find((v) => v.id === me.id)?.team_ids ?? []).filter((id) =>
    policy.queueIds.includes("team:" + id),
  );
  const schema = await validateCatalog(api, teams, a, item);
  const other = a.kind === "merge" ? { ...s, externalId: a.id, version: a.version } : null;
  let priorTarget: string | null = null;
  let mergeTarget = null;
  if (other) {
    if (other.externalId === input.externalId || item.contacts.length !== 1 || item.state === "closed") throw missing();
    const access = await authorizeCase(deps.db, other, "triage");
    const to = subject("conversation", await api(itemPath(other.externalId)));
    if (
      to.externalId !== other.externalId ||
      to.contacts.length !== 1 ||
      to.contacts[0] !== item.contacts[0] ||
      to.queueId !== access.item.queueId ||
      to.updated * 1000 !== access.item.updatedAt.getTime() ||
      to.state === "closed"
    )
      throw stale();
    priorTarget = await lastWrite(deps.db, other);
    related = stamp(to);
    destination = to.title;
    mergeTarget = {
      externalId: other.externalId,
      title: to.title,
      state: to.state,
      channel: to.channel,
      updated: to.updated,
      contacts: to.contacts,
    };
  }
  if (a.kind === "contact" || a.kind === "outbound" || a.kind === "participant") {
    const person = recipients.to[0];
    if (!person) throw missing();
    destination = person.name;
    if (a.kind === "contact") {
      const old = object(await api("/contacts/" + a.id));
      if (keyOf(old.id) !== a.id) throw missing();
      related = [old.updated_at, old.name, old.email, old.phone, old.custom_attributes];
    }
  }
  const request = requestPreview ?? providerAction(input, item, me.id, dir, settings, recipients);
  const fingerprint = digest(s, input, me.id);
  const predecessor = await lastWrite(deps.db, target);
  const binding = hash(
    JSON.stringify([
      input.id,
      s.userId,
      fingerprint,
      predecessor,
      entry.revision,
      auth.owner,
      auth.version,
      type,
      stamp(item),
      related,
      managed?.digest,
      priorTarget,
      headers,
      recipients,
      schema,
      hash(JSON.stringify([object(object(raw).source).recipients, object(object(raw).source).reply_to])),
    ]),
  );
  const after = await authorizeCase(deps.db, target, grantFor(a));
  if (after.installation.revision !== entry.revision) throw stale();
  const audience =
    a.kind === "reply" || a.kind === "outbound"
      ? "customer"
      : a.kind === "note" || a.kind === "contactNote" || a.kind === "companyNote"
        ? "intercom"
        : "workflow";
  return {
    entry,
    request,
    api,
    auth,
    type,
    me,
    item,
    fingerprint,
    predecessor,
    binding,
    other,
    priorTarget,
    previousAck: a.kind === "reply" || a.kind === "note" ? keyOf(partAck(raw, me.id, a)?.id) : null,
    startedAt: Date.now(),
    view: {
      id: input.id,
      action: a,
      externalId: input.externalId,
      version: input.version,
      workspace: entry.label,
      audience,
      title: item.title,
      channel: a.kind === "outbound" ? a.channel : item.channel,
      contacts: audience === "customer" ? recipients.to.map((v) => v.id) : [],
      recipients,
      headers,
      mergeTarget,
      impact: managed?.impact,
      customerFields: schema?.fields.filter((v) => v.visible).map((v) => v.name) ?? [],
      ticketType: schema && "name" in schema ? schema.name : null,
      stateLabel:
        schema && "states" in schema && (a.kind === "ticket" || a.kind === "changeType")
          ? schema.states.find((x) => x.id === a.stateId)
          : undefined,
      sender: me.name ?? me.id,
      senderId: me.id,
      shared,
      destination,
      bulk: input.bulk,
    },
  };
}

export async function reviewOperation(deps: SupportDeps, s: Actor, input: unknown) {
  const prepared = await prepare(deps, s, normalizedIntent(input));
  const confirmation = await challenge(deps.db, s, "operation", { binding: prepared.binding });
  return { ...prepared.view, confirmation };
}
export function partAck(result: unknown, me: string, a: Action) {
  if (a.kind !== "note" && a.kind !== "reply") return null;
  const r = object(result);
  const candidates = [
    ...list(object(r.ticket_parts).ticket_parts),
    ...list(object(r.conversation_parts).conversation_parts),
    r,
  ];
  const rich = a.kind === "note" && a.marks?.length ? formatted(a.body, a.marks) : undefined;
  return candidates.reverse().find((item) => {
    const author = object(item.author);
    return (
      keyOf(author.id) === me &&
      author.type === "admin" &&
      item.redacted !== true &&
      (a.kind === "note"
        ? item.part_type === "note"
        : item.part_type === "comment" ||
          item.part_type === "quick_reply" ||
          (item.part_type === "assignment" && (item.type === "ticket_part" || item.type === "conversation_part"))) &&
      ((rich && item.body === rich) || plain(word(item.body, 100000)) === a.body) &&
      list(item.attachments).length === a.attachments.length
    );
  });
}
function matches(a: Action, item: Subject) {
  switch (a.kind) {
    case "changeType":
      return (
        item.ticket?.typeId === a.typeId &&
        item.ticket.stateId === a.stateId &&
        Object.entries(a.fields).every(([k, v]) => item.attributes[k] === v)
      );
    case "priority":
      return item.priority === a.value;
    case "participant":
      return item.contacts.includes(a.id) !== a.remove;
    case "open":
      return item.state === "open";
    case "close":
      return item.state === "closed";
    case "snooze":
      return item.state === "snoozed" && item.snooze === a.until;
    case "assign":
      return a.type === "team" ? item.queueId === "team:" + a.id : item.admin === (a.id === "0" ? null : a.id);
    case "attributes":
      return (
        (!a.title || item.title === a.title) && Object.entries(a.fields).every(([k, v]) => item.attributes[k] === v)
      );
    case "tag":
      return item.tags.some((t) => t.id === a.id) !== a.remove;
    case "ticket":
      return (
        (!a.assignee || item.admin === a.assignee) &&
        (!a.stateId || item.ticket?.stateId === a.stateId) &&
        Object.entries(a.fields ?? {}).every(([k, v]) => item.attributes[k] === v)
      );
    case "link":
      return item.linked.some((x) => x.kind === "ticket" && x.id === a.id) !== a.remove;
    default:
      return false;
  }
}
/** An accepted transport response alone never marks a delivery as confirmed. */
// A conversion reuses the conversation ID. Unlike creating a linked ticket,
// this does not add a linked_objects entry. Check both records and the people.
export function sameConversion(original: Subject, ticket: Subject, updated: unknown) {
  const source = object(updated);
  const summary = object(source.ticket);
  return (
    ticket.externalId === original.externalId &&
    keyOf(source.id) === ticket.externalId &&
    summary.type === "ticket" &&
    keyOf(summary.id) === ticket.externalId &&
    ticket.contacts.length > 0 &&
    ticket.contacts.length === original.contacts.length &&
    ticket.contacts.every((id) => original.contacts.includes(id))
  );
}
async function observe(deps: SupportDeps, p: Awaited<ReturnType<typeof prepare>>, input: Intent, result: unknown) {
  const a = input.action;
  const id = keyOf(object(result).id);
  if (isManaged(a)) return observeManaged(deps, p, a, result);
  if (a.kind === "contactTag") {
    const tags = await tagsOf(p.api, a.contact);
    const value = object(await p.api("/contacts/" + a.contact));
    if (keyOf(value.id) !== a.contact) throw stale();
    await refreshRecord(deps, p.entry, "contact", { ...value, tags: { data: tags } }, false);
    return { providerId: a.contact, verified: tags.some((v) => v.id === a.id) !== a.remove };
  }
  if (a.kind === "contact") {
    const value = await p.api("/contacts/" + a.id);
    const data = object(value);
    if (keyOf(data.id) !== a.id) throw stale();
    await refreshRecord(deps, p.entry, "contact", value, false);
    return {
      providerId: a.id,
      verified:
        (!a.name || a.name === data.name) &&
        (!a.email || a.email === data.email) &&
        (!a.phone || a.phone === data.phone) &&
        Object.entries(a.fields ?? {}).every(([k, v]) => object(data.custom_attributes)[k] === v),
    };
  }
  if (a.kind === "create" || a.kind === "convert") {
    if (!id) return { providerId: null, verified: false };
    const value = await p.api("/tickets/" + id);
    const created = subject("ticket", value);
    if (id !== created.externalId) throw stale();
    await refreshRecord(deps, p.entry, "ticket", value, false);
    let linked = created.linked.some((x) => x.kind === "conversation" && x.id === p.item.externalId);
    if (a.kind === "convert" && id === p.item.externalId) {
      const raw = await p.api(itemPath(input.externalId));
      linked = sameConversion(p.item, created, raw);
      if (linked) await refreshRecord(deps, p.entry, "conversation", raw, false);
    }
    return { providerId: id, verified: created.ticket?.typeId === a.typeId && linked };
  }
  if (a.kind === "outbound") {
    const key = keyOf(object(result).conversation_id);
    if (!id || !key) return { providerId: id, verified: false };
    const fresh = await p.api(itemPath(key));
    const opened = subject("conversation", fresh);
    const initial = opened.initial;
    const verified =
      opened.externalId === key &&
      opened.contacts.includes(a.contact) &&
      initial?.authorId === p.me.id &&
      initial.role === "admin" &&
      !initial.redacted &&
      (initial.body.trim() === a.body || (!!a.marks?.length && initial.body.trim() === formatted(a.body, a.marks))) &&
      opened.created !== null &&
      opened.created >= Math.floor(p.startedAt / 1000) - 2;
    if (verified) await refreshRecord(deps, p.entry, "conversation", fresh, false);
    return { providerId: id, verified };
  }
  if (a.kind === "merge") {
    if (id !== a.id) return { providerId: a.id, verified: false };
    const from = await p.api(itemPath(input.externalId));
    const to = await p.api(itemPath(a.id));
    const source = subject("conversation", from);
    const target = subject("conversation", to);
    if (source.externalId !== input.externalId || target.externalId !== a.id) throw stale();
    await refreshRecord(deps, p.entry, "conversation", from, false);
    await refreshRecord(deps, p.entry, "conversation", to, false);
    const linked =
      source.linked.some((x) => x.kind === "conversation" && x.id === a.id) ||
      target.linked.some((x) => x.kind === "conversation" && x.id === input.externalId);
    return {
      providerId: a.id,
      verified:
        source.state === "closed" &&
        (linked || target.updated * 1000 >= Math.floor(p.startedAt / 1000) * 1000 - 2000) &&
        target.contacts.length === 1 &&
        target.contacts[0] === p.item.contacts[0],
    };
  }
  const raw = await p.api(itemPath(input.externalId), { preview: a.kind === "priority" });
  const current = subject(p.item.kind, raw);
  if (caseId(current) !== input.externalId) throw missing();
  await refreshRecord(deps, p.entry, current.kind, raw, false);
  if (a.kind === "reply" || a.kind === "note") {
    const ack = partAck(result, p.me.id, a);
    const partId = keyOf(ack?.id);
    let found = partAck(raw, p.me.id, a);
    // Some inboxes return the oldest page first. Re-read at most one extra page, using
    // the original account and case. Never interpret a prior identical message as this send.
    const count = object(object(raw).conversation_parts).total_count;
    const last = typeof count === "number" ? Math.ceil(count / 100) : 0;
    if (current.kind === "conversation" && partId && last > 1 && last <= 100000 && keyOf(found?.id) !== partId) {
      const tail = await p.api(itemPath(input.externalId, last));
      const end = subject("conversation", tail);
      if (caseId(end) !== input.externalId || end.queueId !== current.queueId || end.updated !== current.updated)
        throw stale();
      found = partAck(tail, p.me.id, a);
    }
    return {
      providerId: partId,
      verified:
        !!partId &&
        partId !== p.previousAck &&
        (current.kind !== "conversation" ||
          current.partCount === null ||
          p.item.partCount === null ||
          current.partCount > p.item.partCount) &&
        keyOf(found?.id) === partId &&
        typeof found?.created_at === "number" &&
        found.created_at >= Math.floor(p.startedAt / 1000) - 2,
    };
  }
  return { providerId: id, verified: matches(a, current) };
}
async function prior(deps: SupportDeps, s: Actor, input: Intent) {
  const [r] = await deps.db.select().from(operations).where(op(s, input.id));
  if (!r) return null;
  if (r.userId !== s.userId || r.externalId !== input.externalId || r.fingerprint !== digest(s, input, r.senderId))
    throw stale();
  const [now] = await deps.db
    .select()
    .from(cases)
    .where(and(scoped(cases, s), eq(cases.externalId, input.externalId)));
  if (!now) throw missing();
  const { policy } = await authorizeCase(
    deps.db,
    { ...s, externalId: input.externalId, version: now.version },
    grantFor(input.action),
  );
  if (isManaged(input.action)) {
    allowed(policy, input.action, input.bulk);
    if (!mayOperate(policy, input.action.kind, input.externalId.startsWith("ticket:"))) throw new ForbiddenError();
  }
  return receipt(r);
}
export async function executeOperation(deps: SupportDeps, s: Actor, raw: unknown, confirmation: string) {
  const input = normalizedIntent(raw);
  const replay = await prior(deps, s, input);
  if (replay) return replay;
  const p = await prepare(deps, s, input);
  const target = seen(s, input);
  const current = await deps.db.transaction(async (tx) => {
    const entry = await installation(tx, s, true);
    if (entry.revision !== p.entry.revision) throw stale();
    const info = await authorizeCase(tx, target, grantFor(input.action));
    allowed(info.policy, input.action, input.bulk);
    const [current] = await tx
      .select()
      .from(credentials)
      .where(and(scoped(credentials, s), eq(credentials.kind, p.type), eq(credentials.userId, p.auth.owner)))
      .for("share");
    if (!current || current.senderId !== p.me.id || current.updatedAt.getTime() !== p.auth.version) throw stale();
    const [existing] = await tx.select().from(operations).where(op(s, input.id));
    if (existing) {
      if (existing.userId !== s.userId || existing.fingerprint !== p.fingerprint) throw stale();
      return receipt(existing);
    }
    const check = parse(z.object({ binding: z.string() }), await consume(tx, s, "operation", confirmation));
    if (check.binding !== p.binding) throw stale();
    const covered = [input.externalId];
    if (p.other) {
      await authorizeCase(tx, p.other, "triage");
      if ((await lastWrite(tx, p.other)) !== p.priorTarget) throw stale();
      covered.push(p.other.externalId);
    }
    const [conflict] = await tx
      .select()
      .from(operations)
      .where(
        and(
          scoped(operations, s),
          or(
            inArray(operations.externalId, covered),
            // Account changes may refer to the same contact or ticket type
            // from different conversations. Only one may be in flight.
            isManaged(input.action)
              ? and(inArray(operations.action, managedKinds), eq(operations.state, "sending"))
              : undefined,
            and(eq(operations.action, "merge"), inArray(operations.providerId, covered)),
          ),
          inArray(operations.action, providerActions),
          inArray(operations.state, ["sending", "uncertain"]),
        ),
      )
      .limit(1);
    if (conflict || (await lastWrite(tx, target)) !== p.predecessor)
      throw new ConflictError("Another operator acted or delivery needs verification. Review the case history.");
    await tx.insert(operations).values({
      ...accountKey(s),
      id: input.id,
      userId: s.userId,
      senderId: p.me.id,
      externalId: input.externalId,
      providerId: p.other?.externalId,
      action: input.action.kind,
      fingerprint: p.fingerprint,
      state: "sending",
      observedVersion: input.version,
    });
    return null;
  });
  if (current) return current;
  let state = "uncertain",
    reason: string | null = "not_observed",
    providerId: string | null = p.other?.externalId ?? null;
  let sent = false,
    acknowledged = false;
  try {
    const final = await authorizeCase(deps.db, target, grantFor(input.action));
    if (final.installation.revision !== p.entry.revision) throw stale();
    if (p.other) await authorizeCase(deps.db, p.other, "triage");
    const verified = await readCredential(deps, s, p.type, p.auth.owner);
    if (verified.token !== p.auth.token || verified.version !== p.auth.version) throw stale();
    const { path, ...params } = p.request;
    sent = true;
    const result = await p.api(path, params);
    acknowledged = true;
    providerId = p.other?.externalId ?? keyOf(object(result).id);
    const outcome = await observe(deps, p, input, result);
    providerId = outcome.providerId ?? providerId;
    if (outcome.verified) {
      state = "done";
      reason = null;
    }
  } catch (err) {
    if (!sent) {
      state = "rejected";
      reason = "permission_changed";
    } else if (
      !acknowledged &&
      err instanceof ProviderError &&
      [400, 401, 403, 404, 422, 429].includes(err.status) &&
      (!providerId || !!p.other)
    ) {
      state = "rejected";
      reason = err.code;
    }
  }
  return deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .update(operations)
      .set({ state, reason, providerId, updatedAt: new Date() })
      .where(and(op(s, input.id), eq(operations.state, "sending")))
      .returning();
    if (!saved) throw stale();
    if (state === "done" && p.other) await retainLinks(tx, s, input.externalId, p.other.externalId);
    // A confirmed delivery removes only an unchanged draft in the same audience.
    // Leave concurrent edits and unverified sends available for reconciliation.
    const a = input.action;
    if (state === "done" && (a.kind === "reply" || a.kind === "note")) {
      await tx
        .delete(work)
        .where(
          and(
            scoped(work, s),
            eq(work.userId, s.userId),
            eq(work.externalId, input.externalId),
            eq(work.kind, "draft"),
            eq(work.key, a.kind),
            lte(work.updatedAt, new Date(p.startedAt)),
            sql`btrim(${work.data}->>'text')=${a.body}`,
            a.kind === "note" && a.draftRevision
              ? sql`${work.data}->>'revision'=${a.draftRevision}`
              : sql`${work.data}->'marks' is null`,
          ),
        );
    }
    return receipt(saved);
  });
}
async function retainLinks(tx: Transaction, s: Actor, from: string, to: string) {
  const existing = await tx
    .select({ kind: links.kind, targetId: links.targetId })
    .from(links)
    .where(
      and(
        scoped(links, s),
        eq(links.externalId, from),
        inArray(links.kind, ["task", "file", "mission", "wiki", "forum", "message", "github", "managed_forum"]),
      ),
    );
  await tx
    .insert(links)
    .values([
      ...existing.map((x) => ({ ...accountKey(s), externalId: to, ...x })),
      { ...accountKey(s), externalId: from, kind: "merged_into", targetId: to },
    ])
    .onConflictDoNothing();
}
export async function operationHistory(deps: SupportDeps, s: Target) {
  await authorizeCase(deps.db, s);
  const rows = await deps.db
    .select()
    .from(operations)
    .where(and(scoped(operations, s), eq(operations.externalId, s.externalId)))
    .orderBy(desc(operations.createdAt))
    .limit(30);
  return rows.map((r) => ({ ...receipt(r), actor: r.userId }));
}
/** A person compares Intercom and OS before resolving an uncertain outcome. This
 * changes only the receipt. There is no automatic re-send, including after a restart. */
export async function reconcileOperation(deps: SupportDeps, s: Target, id: string, confirmed: boolean) {
  return deps.db.transaction(async (tx) => {
    const { policy } = await authorizeCase(tx, s);
    const [existing] = await tx
      .select()
      .from(operations)
      .where(and(op(s, id), eq(operations.externalId, s.externalId), eq(operations.state, "uncertain")))
      .for("update");
    if (!existing) throw stale();
    if (existing.userId !== s.userId) throw new ForbiddenError();
    if (
      managedKinds.some((kind) => kind === existing.action) &&
      !mayOperate(policy, existing.action, s.externalId.startsWith("ticket:"))
    )
      throw new ForbiddenError();
    if (confirmed && existing.action === "merge" && existing.providerId) {
      const [to] = await tx
        .select()
        .from(cases)
        .where(and(scoped(cases, s), eq(cases.externalId, existing.providerId)));
      if (
        !to ||
        !hasRight(
          (await authorizeCase(tx, { ...s, externalId: to.externalId, version: to.version }, "triage")).policy,
          "mergeCases",
        )
      )
        throw missing();
      await retainLinks(tx, s, s.externalId, to.externalId);
    }
    const [saved] = await tx
      .update(operations)
      .set({
        state: confirmed ? "done" : "cancelled",
        reason: confirmed ? "manually_observed" : "manually_absent",
        updatedAt: new Date(),
      })
      .where(op(s, id))
      .returning();
    if (!saved) throw stale();
    return receipt(saved);
  });
}
