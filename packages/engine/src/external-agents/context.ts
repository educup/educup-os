import type { BlobStoreResolver } from "@agenteschat/adapters";
import { and, type Database, desc, eq, inArray, isNull, lt, or, schema, sql } from "@agenteschat/db";
import { NotFoundError } from "../errors";
import { filesAdmissible, heldMessageSql } from "../personal-agents/admit";
import { attachedFileSql } from "./context-files";
import { mintExternalFileLink } from "./file-links";
import type { ExternalAgentPrincipal } from "./principal";
import { externalAccessMode, externalContextSql, externalReadable, rememberExternalContext } from "./reach";
import { activeT3Access, activeT3Wake } from "./t3";
import { personalConnection, requestAccess, standingT3Channel } from "./t3-context";
import { toRead } from "./traffic";
import { wakeById } from "./wakes";

const { messages: m, channels, artifacts: a, artifactVersions: v } = schema;
export const EXTERNAL_CONTEXT_TOOLS = [
  "get_invocation_context",
  "get_message",
  "search_messages",
  "get_channel_info",
  "list_attachments",
  "get_attachment",
  "download_attachment",
  "get_attachment_link",
] as const;
const missing = () => new NotFoundError("Conversation not found", "external_agent.channel");
/** `link`: the server's secret and address, to mint `get_attachment_link`'s links; absent, that tool refuses. */
type Deps = { db: Database; blobs?: BlobStoreResolver; link?: { secret: string; publicUrl: string } };
type Filters = {
  wake_id?: string;
  request_message_id?: string;
  conversation_id?: string;
  message_id?: string;
  before?: string;
  limit?: number;
  text?: string;
  author_id?: string;
  since?: string;
  until?: string;
  content_type?: string;
  attachment_id?: string;
  offset?: number;
  length?: number;
  version?: number;
};

export async function invocation(db: Database, p: ExternalAgentPrincipal, id: string) {
  if (p.t3 && (await activeT3Wake(db, p)) !== id) throw missing();
  return invocationView(db, p, id);
}
async function invocationView(db: Database, p: ExternalAgentPrincipal, id: string) {
  const wake = await wakeById(db, id);
  if (!wake || wake.agentId !== p.agentId || wake.orgId !== p.orgId) throw missing();
  return wake.view;
}

export async function contextRead(
  deps: Deps,
  p: ExternalAgentPrincipal,
  /** `attachment_file`: what a download link opens (`openExternalFileLink`), never a tool of its own. */
  tool: (typeof EXTERNAL_CONTEXT_TOOLS)[number] | "read_thread" | "read_conversation" | "attachment_file",
  q: Filters,
) {
  if (!p.scopes.includes("read")) throw missing();
  const { db } = deps;
  const request = q.request_message_id;
  const access = p.t3
    ? request
      ? await requestAccess(db, p, request, q.wake_id)
      : q.wake_id
        ? await activeT3Access(db, p, q.wake_id)
        : null
    : null;
  if (p.t3 && q.wake_id && !access) throw missing();
  const id = access?.id ?? q.wake_id;
  const standing = !id && p.t3 ? await personalConnection(db, p) : null;
  if (!id && !standing) throw missing();
  const wake = id ? await invocationView(db, p, id) : null;
  const channel = q.conversation_id ?? (q.message_id || q.attachment_id ? undefined : wake?.conversation_id);
  const scope = and(
    eq(m.orgId, p.orgId),
    channel ? eq(m.channelId, channel) : undefined,
    externalReadable(p.agentId),
    id ? externalContextSql(p.agentId, id) : standingT3Channel(p, sql`${m.channelId}`),
    sql`not ${heldMessageSql(sql`${m}`)}`,
  );
  const filter = and(
    scope,
    q.author_id ? or(eq(m.authorUserId, q.author_id), sql`${m.authorAgentId}::text=${q.author_id}`) : undefined,
    q.since ? sql`${m.createdAt}>=${q.since}::timestamptz` : undefined,
    q.until ? sql`${m.createdAt}<${q.until}::timestamptz` : undefined,
  );
  const limit = q.limit ?? 30;
  const remember = async (ids: string[], files: { id: string; version: number; messageId: string }[] = []) => {
    if (!wake || !id) {
      const end = await personalConnection(db, p);
      if (!standing || end.binding.generation !== standing.binding.generation || end.proof.link !== standing.proof.link)
        throw missing();
      const unique = [...new Set(ids)];
      if (
        unique.length &&
        (
          await db
            .select({ id: m.id })
            .from(m)
            .where(and(scope, inArray(m.id, unique)))
        ).length !== unique.length
      )
        throw missing();
      return;
    }
    await rememberExternalContext(
      db,
      p.agentId,
      id,
      [...new Set([wake.message_id, ...ids])],
      files.map(({ id, version, messageId }) => ({ id, version, messageId })),
      access?.proof,
    );
    if (access) {
      const end = await activeT3Access(db, p, id);
      if (end?.id !== access.id || end.proof.link !== access.proof.link) throw missing();
    }
  };
  const one = async (id: string) => {
    const [row] = await db
      .select()
      .from(m)
      .where(and(scope, eq(m.id, id)));
    if (!row) throw missing();
    return row;
  };
  if (tool === "get_invocation_context" || tool === "get_message") {
    const target = q.message_id ?? wake?.message_id;
    if (!target) throw missing();
    const row = await one(target);
    const [message] = await toRead(db, p, [row]);
    await remember([row.id]);
    if (tool === "get_message") return { message };
    if (!wake || !id) throw missing();
    const access = await externalAccessMode(db, p.agentId, id);
    if (!access) throw missing();
    const { untrusted_snippet: _, ...event } = wake;
    return {
      ...event,
      message,
      access,
      delivery: p.t3 ? "bridge" : p.scopes.includes("write") ? "reply_to_message" : "read_only",
    };
  }
  if (tool === "get_channel_info") {
    const [info] = await db
      .select({ id: channels.id, name: channels.name, kind: channels.kind, messageId: m.id })
      .from(m)
      .innerJoin(channels, and(eq(channels.orgId, m.orgId), eq(channels.id, m.channelId)))
      .where(scope)
      .limit(1);
    if (!info) throw missing();
    await remember([info.messageId]);
    return {
      conversation: { id: info.id, kind: info.kind, name: info.kind === "dm" ? null : info.name },
    };
  }
  if (tool === "read_thread" || tool === "read_conversation" || tool === "search_messages") {
    const target = tool === "read_thread" ? await one(q.message_id ?? wake?.message_id ?? "") : null;
    const rootId = target?.threadId ?? target?.id;
    const rows = await db
      .select()
      .from(m)
      .where(
        and(
          filter,
          target && rootId
            ? and(eq(m.channelId, target.channelId), eq(m.threadId, rootId))
            : tool === "read_conversation"
              ? isNull(m.threadId)
              : undefined,
          q.before ? lt(m.id, q.before) : undefined,
          q.text ? sql`strpos(lower(${m.body}),lower(${q.text}))>0` : undefined,
        ),
      )
      .orderBy(desc(m.id))
      .limit(limit + 1);
    const more = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const list = await toRead(db, p, page);
    const next_before = more ? page[0]?.id : null;
    if (!target || !rootId) {
      await remember(page.map((x) => x.id));
      return { messages: list, next_before };
    }
    const [root] = await db
      .select()
      .from(m)
      .where(and(scope, eq(m.channelId, target.channelId), eq(m.id, rootId)));
    const [message, thread_root] = await toRead(db, p, root ? [target, root] : [target]);
    await remember([target.id, ...(root ? [root.id] : []), ...page.map((x) => x.id)]);
    return { message, thread_root: thread_root ?? null, replies: list, next_before };
  }
  // Only attached file versions in this exact conversation. A Drive link, newer revision or detached file grants nothing.
  const files = async () =>
    db
      .select({
        id: a.id,
        name: v.fileName,
        type: v.contentType,
        size: v.size,
        version: v.version,
        key: v.blobKey,
        storage: v.storageConfigId,
        messageId: m.id,
        channelId: m.channelId,
        author: m.authorUserId,
        created: m.createdAt,
      })
      .from(m)
      .innerJoin(a, attachedFileSql(p.agentId))
      .innerJoin(v, and(eq(v.orgId, m.orgId), eq(v.artifactId, a.id), eq(v.version, a.currentVersion)))
      .where(
        and(
          filter,
          q.attachment_id ? eq(a.id, q.attachment_id) : undefined,
          q.message_id ? eq(m.id, q.message_id) : undefined,
          q.content_type ? eq(v.contentType, q.content_type) : undefined,
          q.version ? eq(v.version, q.version) : undefined,
          q.before
            ? sql`(${m.id},${a.id}) < (${q.before.split(":")[0]}::uuid,${q.before.split(":")[1]}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(m.id), desc(a.id))
      .limit(q.attachment_id ? 1 : limit + 1);
  const rows = await files();
  const admitted = await filesAdmissible(
    db,
    p.orgId,
    null,
    rows.map((x) => x.id),
  );
  const selected = rows.slice(0, limit).filter((x) => admitted.has(x.id));
  const summary = (x: (typeof rows)[number]) => ({
    attachment_id: x.id,
    message_id: x.messageId,
    conversation_id: x.channelId,
    author_id: x.author,
    created_at: x.created.toISOString(),
    name: { untrusted_text: x.name ?? "file" },
    content_type: x.type,
    size: x.size,
    version: x.version,
  });
  if (tool === "list_attachments") {
    await remember(
      selected.map((x) => x.messageId),
      selected,
    );
    const last = rows[limit - 1];
    return {
      attachments: selected.map(summary),
      next_before: rows.length > limit && last ? `${last.messageId}:${last.id}` : null,
    };
  }
  const file = selected[0];
  if (!file) throw missing();
  if (tool === "get_attachment") {
    await remember([file.messageId], [file]);
    return { attachment: summary(file) };
  }
  if (tool === "get_attachment_link" || tool === "attachment_file") {
    // Pinned like a download: the exact message and version, so a link never follows the file to a newer revision.
    if (!q.message_id || !q.version || !deps.blobs) throw missing();
    await remember([file.messageId], [file]);
    if (tool === "attachment_file") return { file };
    if (!deps.link) throw missing();
    const link = mintExternalFileLink(deps.link, p, {
      attachment_id: file.id,
      message_id: file.messageId,
      version: file.version,
      ...(request ? { request_message_id: request } : {}),
      ...(q.wake_id ? { wake_id: q.wake_id } : {}),
    });
    return { attachment: summary(file), download_url: link.url, expires_at: link.expires_at };
  }
  const start = q.offset ?? 0,
    end = Math.min(file.size, start + (q.length ?? 32768));
  if (!deps.blobs || start > file.size) throw missing();
  const store = await deps.blobs.forConfig(p.orgId, file.storage);
  const bytes =
    start === end
      ? new Uint8Array()
      : store.stream
        ? await store.stream(file.key, { start, end: end - 1 }).then((s) => (s ? new Response(s).bytes() : null))
        : (await store.get(file.key))?.body.subarray(start, end);
  if (!bytes || bytes.length !== end - start) throw missing();
  const [current] = await files();
  if (
    !current ||
    current.key !== file.key ||
    current.messageId !== file.messageId ||
    !(await filesAdmissible(db, p.orgId, null, [file.id])).has(file.id)
  )
    throw missing();
  await remember([file.messageId], [file]);
  return {
    attachment: summary(file),
    offset: start,
    next_offset: end < file.size ? end : null,
    untrusted_base64: Buffer.from(bytes).toString("base64"),
  };
}
