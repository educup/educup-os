import { and, eq, gt, schema, type Transaction } from "@agenteschat/db";
import type { SupportAccount } from "../support-inbox";
import { conversationPage, isInternalPart, type Part, type Subject } from "./normalize";
import { accountKey, scoped } from "./policy";
import { object } from "./provider";

const { supportSearchPages: pages } = schema;

export function transcriptPage(item: Subject, raw: unknown, page: number) {
  const source = object(raw);
  const ticket = item.ticket;
  const hasParts = Array.isArray(object(source.conversation_parts).conversation_parts);
  const info = ticket
    ? { parts: ticket.parts, next: null }
    : hasParts
      ? conversationPage(raw, page)
      : { parts: [], next: item.partCount === 0 ? null : 1 };
  const messages: string[] = [];
  const notes: string[] = [];
  const append = (p: Part) => {
    if (p.redacted) return;
    const target = isInternalPart(p) ? notes : messages;
    if (p.body) target.push(p.body);
    for (const t of p.tags ?? []) if (t.name) target.push(t.name);
    for (const a of p.attachments) target.push(a.name);
  };
  if (page === 1 && item.initial) append(item.initial);
  for (const p of info.parts) append(p);
  const normalize = (lines: string[]) => lines.join("\n").replaceAll("\0", "").toLowerCase();
  return {
    messages: normalize(messages),
    notes: normalize(notes),
    next: ticket && !Array.isArray(object(source.ticket_parts).ticket_parts) ? 1 : (info.next ?? 0),
  };
}

const sameRecord = (s: SupportAccount, kind: string, id: string) =>
  and(scoped(pages, s), eq(pages.kind, kind), eq(pages.externalId, id));
export async function forgetTranscript(tx: Transaction, s: SupportAccount, kind: string, id: string) {
  await tx.delete(pages).where(sameRecord(s, kind, id));
}

export async function indexTranscript(
  tx: Transaction,
  s: SupportAccount,
  item: Subject,
  page: number,
  content: ReturnType<typeof transcriptPage>,
  changed: boolean,
) {
  const { kind, externalId } = item;
  // A new version invalidates old pages immediately, even before the point
  // reads catch up. Rechecking an unchanged version replaces just that page.
  if (changed || !content.next) {
    await tx.delete(pages).where(and(sameRecord(s, kind, externalId), gt(pages.page, page)));
  }
  const values = { messages: content.messages, notes: content.notes };
  await tx
    .insert(pages)
    .values({ ...accountKey(s), kind, externalId, page, ...values })
    .onConflictDoUpdate({
      target: [pages.orgId, pages.connectionId, pages.kind, pages.externalId, pages.page],
      set: values,
    });
}
