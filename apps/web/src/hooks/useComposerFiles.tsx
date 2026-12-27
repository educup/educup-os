import { useMaxFileBytes } from "@agenteschat/client";
import {
  byPercent,
  fileIcon,
  fitsUpload,
  formatBytes,
  MAX_PREVIEW_BYTES,
  previewKind,
  previewKindOfName,
} from "@agenteschat/client/lib/files";
import type { DroppedFolder } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useUploadFailed } from "@/components/Limits";
import { useOrg } from "@/components/org-context";
import { holdPage } from "@/lib/leave-guard";
import { objectUrls } from "@/lib/object-urls";
import { stoppableUpload } from "@/lib/stoppable-upload";
import { useToast } from "@/lib/toast";
import { composerFileCards } from "./composer-file-cards";
import type { PendingFile } from "./useFileDraft";
import { useFolderRefused } from "./useFileDrop";

export type { PendingFile } from "./useFileDraft";

/** Files one message or comment takes: the server's limit (`MAX_MESSAGE_ATTACHMENTS`). */
export const MAX_ATTACHMENTS = 10;

type Looks = Pick<PendingFile, "preview" | "media">;

interface Held {
  upload: ReturnType<typeof stoppableUpload>;
  /** The file itself, for its thumbnail to be made again and to send it again after a failure. */
  file: File;
  looks: Looks;
}

/**
 * What a picked file shows on its card, from the file itself: a picture as its thumbnail, a video for its still, a PDF
 * for its first page, one small enough to read whole (pdf.js reads a local file in one piece). By the name where the
 * system gave no type: the browser draws nothing it can't read, and the card keeps the file's paper.
 */
function localLooks(file: File): Looks {
  const kind = previewKind(file.type) ?? previewKindOfName(file.name);
  const shown =
    kind === "image" || kind === "video" || (kind === "pdf" && file.size <= MAX_PREVIEW_BYTES) ? kind : null;
  const url = shown ? objectUrls.create(file) : null;
  if (!shown || !url) return {};
  return shown === "image" ? { preview: url } : { media: { kind: shown, url } };
}

const free = ({ preview, media }: Looks) => {
  if (preview) objectUrls.revoke(preview);
  if (media) objectUrls.revoke(media.url);
};

/**
 * The files of a composer: each one goes to the Drive right away (in `channelId`, or the org's Drive), sending waits
 * for them, and one that failed goes again from its card. Gives the composer its `attachments` and `onFiles`. A
 * conversation's own box keeps its files with its draft instead (`useFileDraft`).
 */
export function useComposerFiles(channelId: string | null, focus?: () => void, threadId?: string | null) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const failed = useUploadFailed();
  const maxBytes = useMaxFileBytes();
  const [files, setFiles] = useState<PendingFile[]>([]);
  const update = (key: string, patch: Partial<PendingFile>) =>
    setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  /** Each file in the box, by its key: its upload, and what its card shows while the box is on screen. */
  const held = useRef(new Map<string, Held>());
  // The box went: nothing goes on sending files into it, and its thumbnails are freed. One that was only behind another
  // conversation comes back as it was, and what was still going up goes again.
  useEffect(() => {
    const all = held.current;
    for (const [key, h] of all) {
      if (!h.looks.preview && !h.looks.media) {
        const looks = localLooks(h.file);
        h.looks = looks;
        setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...looks } : f)));
      }
      h.upload.resume();
    }
    return () => {
      for (const h of all.values()) {
        h.upload.stop();
        free(h.looks);
        h.looks = {};
      }
    };
  }, []);
  const drop = (gone: (key: string) => boolean) => {
    for (const [key, h] of held.current) {
      if (!gone(key)) continue;
      h.upload.drop();
      free(h.looks);
      held.current.delete(key);
    }
    setFiles((prev) => prev.filter((f) => !gone(f.key)));
  };
  const uploading = files.some((f) => f.status === "uploading");
  useEffect(() => (uploading ? holdPage() : undefined), [uploading]);
  const send = (key: string, file: File) => {
    const place = channelId ? { channelId, ...(threadId ? { threadId } : {}) } : {};
    return stoppableUpload(api, org.id, file, place, {
      progress: byPercent((progress) => update(key, { progress })),
      waiting: (waiting) => update(key, { waiting, progress: undefined }),
      done: (saved) =>
        update(key, { status: "done", ref: { id: saved.id, version: saved.version, title: saved.title } }),
      failed: (error) => {
        update(key, {
          status: "failed",
          again: () => {
            const h = held.current.get(key);
            if (!h) return;
            update(key, { status: "uploading", progress: undefined, again: undefined });
            h.upload = send(key, file);
          },
        });
        failed(error);
      },
    });
  };
  const folderRefused = useFolderRefused();
  const add = (list: File[], folder?: DroppedFolder) => {
    const room = MAX_ATTACHMENTS - files.length;
    if (folderRefused(folder, list.length, room)) return;
    if (list.length > room) toast.show(t("channel.tooManyFiles", { max: MAX_ATTACHMENTS }), "error");
    for (const file of list.slice(0, Math.max(0, room))) {
      if (!fitsUpload(file, maxBytes)) {
        toast.show(t("files.tooLarge", { name: file.name, max: formatBytes(i18n.language, maxBytes) }), "error");
        continue;
      }
      const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const looks = localLooks(file);
      setFiles((prev) => [
        ...prev,
        { key, name: file.name, icon: fileIcon(file.name, file.type), size: file.size, ...looks, status: "uploading" },
      ]);
      held.current.set(key, { upload: send(key, file), file, looks });
    }
    focus?.();
  };
  const attached = files.flatMap((f) => (f.status === "done" && f.ref ? [f.ref] : []));
  return {
    attached,
    /** The files as they are now, for a box that draws them its own way (a task's grid). */
    items: files,
    remove: (key: string) => drop((x) => x === key),
    uploading,
    onFiles: add,
    clear: () => drop(() => true),
    attachments: composerFileCards(files, { t, locale: i18n.language, remove: (key) => drop((x) => x === key) }),
  };
}
