import type { ReplyTarget } from "@agenteschat/client/lib/notifications";
import { blocksOf, type Inline, parseInline } from "../chat/logic";
import type { LocalFile } from "../files/upload-part";

export const hasInboxFormatting = (text: string) => /[*_`[\n]/.test(text);

/** The whole preview opens one conversation. No link, mention or phone number can take over the tap. */
export function inboxInline(text: string, rowCount: (count: number) => string): Inline[] {
  const spans = text.includes("\n")
    ? blocksOf(text).flatMap<Inline>((block, index) => {
        const before: Inline[] = index ? [{ kind: "text", text: "\n" }] : [];
        if (block.kind === "table") {
          const columns = block.header.map((cell) => cell.map((span) => span.text).join("")).join(" · ");
          return [...before, { kind: "text", text: `${columns} · ${rowCount(block.rows.length)}` }];
        }
        if (block.kind === "code") return [...before, { kind: "code", text: block.text }];
        if (block.kind === "bullet") before.push({ kind: "text", text: block.ordinal ? `${block.ordinal}. ` : "• " });
        return [...before, ...(block.kind === "details" ? block.summary : block.inline)];
      })
    : parseInline(text);
  return spans.map((span) =>
    span.kind === "bold" || span.kind === "italic" || span.kind === "code" ? span : { kind: "text", text: span.text },
  );
}

export function inboxAccess(
  target: ReplyTarget | null,
  channels: readonly { id: string; isMember: boolean; can?: { post?: boolean } | null }[] | undefined,
  mayUpload: boolean,
) {
  const channel = target?.kind === "message" ? channels?.find((c) => c.id === target.channelId) : undefined;
  const readOnly = !!channel && (!channel.isMember || channel.can?.post === false);
  return { readOnly, canAttach: mayUpload && !!channel && !readOnly };
}

export type ReplyFile = LocalFile;

export async function prepareReply(
  target: ReplyTarget | null,
  draft: string,
  files: readonly ReplyFile[],
  upload: (file: LocalFile, scope: { channelId: string; threadId?: string }) => Promise<{ id: string }>,
  uploaded = new WeakMap<ReplyFile, string>(),
) {
  const text = draft.trim();
  if (!target || (!text && !files.length)) return null;
  if (!files.length) return { target, text };
  if (target.kind !== "message") return null;
  const scope = { channelId: target.channelId, ...(target.threadId ? { threadId: target.threadId } : {}) };
  const attachments: string[] = [];
  for (const file of files) {
    // Keep prior successes when one upload fails or the post needs a retry.
    const id = uploaded.get(file) ?? (await upload(file, scope)).id;
    uploaded.set(file, id);
    attachments.push(id);
  }
  return { target, text, attachments };
}
