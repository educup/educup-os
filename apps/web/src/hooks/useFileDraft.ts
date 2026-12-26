import { type ApiClient, ApiError, SEND_ANSWER_MS } from "@agenteschat/client";
import { type DraftFile, filesNotIn } from "@agenteschat/client/lib/composer-drafts";
import { answerWithin, isGone, withServerTries } from "@agenteschat/client/lib/errors";
import { fileIcon, isPreviewImage } from "@agenteschat/client/lib/files";
import { imageSize } from "@agenteschat/ui/image-size";
import { useCallback, useLayoutEffect } from "react";
import { boxes, type PendingFile, trackDraftUploads } from "@/lib/composer-files";
import { objectUrls } from "@/lib/object-urls";
import { readComposerDraft, writeComposerDraftFiles } from "./useComposerDraft";

export { forgetComposerFiles as forgetFileDrafts, type PendingFile } from "@/lib/composer-files";

const MAX_TAB_FILES = 20;
const MAX_TAB_UPLOAD_BYTES = 100 * 1024 * 1024;
const THUMB_EDGE = 128;
const THUMB_BYTES = 48 * 1024;
const MAX_THUMB_SOURCE_PIXELS = 16_000_000;
const THUMB_HEADER_BYTES = 256 * 1024;
const MAX_THUMB_DECODES = 2;
let decoding = 0;

/** Decode the image only to produce a small preview. Never retain the original in an object URL. */
export async function draftThumbnail(file: Blob, signal: AbortSignal): Promise<string | null> {
  if (signal.aborted || typeof createImageBitmap !== "function" || decoding >= MAX_THUMB_DECODES) return null;
  decoding++;
  try {
    const size = imageSize(new Uint8Array(await file.slice(0, THUMB_HEADER_BYTES).arrayBuffer()));
    if (!size || size.width * size.height > MAX_THUMB_SOURCE_PIXELS || signal.aborted) return null;
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    try {
      if (signal.aborted) return null;
      const scale = Math.min(1, THUMB_EDGE / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.7));
    return blob && blob.size <= THUMB_BYTES && !signal.aborted ? objectUrls.create(blob) : null;
  } catch {
    return null;
  } finally {
    // Abort cannot stop a decode already in the browser. Its slot is held until the promise settles.
    decoding--;
  }
}

const uploaded = (files: readonly PendingFile[]): DraftFile[] =>
  files.flatMap((f) => (f.ref ? [{ id: f.ref.id, name: f.name, size: f.size }] : []));

function write(name: string, value: readonly PendingFile[]) {
  const before = boxes.get(name);
  if (value === before) return;
  boxes.set(name, () => value);
  const now = new Map(value.map((f) => [f.key, f]));
  for (const f of before) {
    const current = now.get(f.key);
    if (f.preview && f.preview !== current?.preview) objectUrls.revoke(f.preview);
    if (!current) f.upload?.drop();
  }
  trackDraftUploads();
}

export type SetFileDraft = (next: PendingFile[] | ((old: readonly PendingFile[]) => readonly PendingFile[])) => void;

/** The tab keeps active uploads. Only already uploaded ids and their display names and sizes reach browser storage. */
export function useFileDraft(userId: string, key: string, restore?: { api: ApiClient; orgId: string; max: number }) {
  const name = `${userId}:${key}`;
  const files = boxes.use(name);
  const set: SetFileDraft = useCallback(
    (next) => {
      const current = boxes.get(name);
      let value = typeof next === "function" ? next(current) : next;
      if (value === current) return;
      const before = uploaded(current);
      const after = uploaded(value);
      const added = filesNotIn(after, before);
      if (added.length > 0 || after.length !== before.length) {
        // Store only changes made here. Other tabs can have files of their own in this draft.
        writeComposerDraftFiles(userId, key, before, after);
        if (added.length > 0) {
          const saved = readComposerDraft(userId, key)?.files ?? [];
          value = value.map((f) =>
            f.ref && added.some((a) => a.id === f.ref?.id) ? { ...f, kept: saved.some((a) => a.id === f.ref?.id) } : f,
          );
        }
      }
      write(name, value);
    },
    [name, userId, key],
  );
  const add = useCallback(
    (incoming: PendingFile[], perDraft: number) => {
      if (incoming.length === 0) return "added";
      const current = boxes.get(name);
      if (current.length + incoming.length > perDraft) return "draft_full";
      const all = [...boxes.all(), ...incoming];
      const uploading = all.reduce((sum, f) => sum + (f.status === "uploading" && !f.ref ? f.size : 0), 0);
      if (all.length > MAX_TAB_FILES || uploading > MAX_TAB_UPLOAD_BYTES) return "tab_full";
      set([...current, ...incoming]);
      return "added";
    },
    [name, set],
  );
  const { api, orgId, max } = restore ?? {};
  useLayoutEffect(() => {
    if (!api || !orgId || !max) return;
    const saved = () => readComposerDraft(userId, key)?.files ?? [];
    const follow = () => {
      const latest = saved();
      const current = boxes.get(name);
      const left = current.filter((f) => !f.kept || latest.some((item) => item.id === f.ref?.id));
      if (left.length !== current.length) write(name, left);
    };
    follow();
    if (!boxes.get(name).length) {
      const back = saved().slice(0, Math.min(max, Math.max(0, MAX_TAB_FILES - boxes.all().length)));
      const pending = back.map(({ id, name: filename, size }): PendingFile => {
        // Each restore gets its own key. A late answer cannot update a later session, even for the same file.
        const local = crypto.randomUUID();
        const stop = new AbortController();
        const update = (patch: Partial<PendingFile>) => {
          if (!stop.signal.aborted) set((now) => now.map((f) => (f.key === local ? { ...f, ...patch } : f)));
        };
        const check = async () => {
          update({ status: "uploading", again: undefined });
          try {
            const { version, title, content } = await answerWithin(
              withServerTries(() => api.artifacts.get(orgId, id)),
              SEND_ANSWER_MS,
            );
            if (stop.signal.aborted) return;
            update({ status: "done", ref: { id, version, title } });
            if (content.kind !== "file" || !isPreviewImage(content) || typeof createImageBitmap !== "function") return;
            // The same header, decode and thumbnail budgets as a local drop. Never keep a URL to the full image.
            const bytes = await api.artifacts.fileBlob(orgId, id, version, stop.signal).catch(() => null);
            if (!bytes) return;
            const preview = await draftThumbnail(bytes, stop.signal);
            if (preview) {
              if (stop.signal.aborted) objectUrls.revoke(preview);
              else update({ preview });
            }
          } catch (error) {
            if (stop.signal.aborted) return;
            if (isGone(error) || (error instanceof ApiError && error.status === 403))
              set((now) => now.filter((f) => f.key !== local));
            else update({ status: "failed", again: check });
          }
        };
        return {
          key: local,
          name: filename,
          icon: fileIcon(filename),
          size,
          status: "uploading",
          ref: { id },
          kept: true,
          again: check,
          upload: { drop: () => stop.abort() },
        };
      });
      if (pending.length) {
        write(name, pending);
        for (const file of pending) void file.again?.();
      }
    }
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [api, orgId, max, key, name, userId, set]);
  return [files, set, add] as const;
}
