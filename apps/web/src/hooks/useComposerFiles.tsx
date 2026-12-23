import type { ArtifactRef } from "@agenteschat/client";
import { fileIcon, fitsUpload, formatBytes, MAX_UPLOAD_MB, previewKind } from "@agenteschat/client/lib/files";
import { ComposerFile, type IconName } from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useUploadFailed } from "@/components/Limits";
import { useOrg } from "@/components/org-context";
import { holdPage } from "@/lib/leave-guard";
import { objectUrls } from "@/lib/object-urls";
import { stoppableUpload } from "@/lib/stoppable-upload";
import { useToast } from "@/lib/toast";

const MAX_ATTACHMENTS = 10;

/** A file picked for the next comment: uploading, uploaded (with its Drive ref) or failed. */
export interface PendingFile {
  key: string;
  name: string;
  icon: IconName;
  size: number;
  /** An image's local thumbnail (an object URL, revoked when the file leaves the box). */
  preview?: string;
  status: "uploading" | "done" | "failed";
  /** The share sent so far, 0 to 1, once the upload reports it. */
  progress?: number;
  /** Uploading, and the connection is gone: it goes again by itself once it is back. */
  waiting?: boolean;
  ref?: ArtifactRef;
}

interface Held {
  upload: ReturnType<typeof stoppableUpload>;
  /** The file itself when it is an image, for its thumbnail to be made again. */
  picture: File | undefined;
  preview: string | undefined;
}

/**
 * Files for a composer that isn't the chat (an issue comment): each one goes
 * to the Drive right away (in `channelId`, or the org's Drive), sending waits
 * for them. Gives the composer its `attachments` and `onFiles`.
 */
export function useComposerFiles(channelId: string | null, focus?: () => void, threadId?: string | null) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const failed = useUploadFailed();
  const [files, setFiles] = useState<PendingFile[]>([]);
  /** Each file in the box, by its key: its upload, and its thumbnail while the box is on screen. */
  const held = useRef(new Map<string, Held>());
  // The box went: nothing goes on sending files into it, and its thumbnails are freed. One that was only behind another
  // conversation comes back as it was, and what was still going up goes again.
  useEffect(() => {
    const all = held.current;
    for (const [key, h] of all) {
      if (h.picture && !h.preview) {
        const preview = objectUrls.create(h.picture) ?? undefined;
        h.preview = preview;
        setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, preview } : f)));
      }
      h.upload.resume();
    }
    return () => {
      for (const h of all.values()) {
        h.upload.stop();
        if (h.preview) objectUrls.revoke(h.preview);
        h.preview = undefined;
      }
    };
  }, []);
  const drop = (gone: (key: string) => boolean) => {
    for (const [key, h] of held.current) {
      if (!gone(key)) continue;
      h.upload.drop();
      if (h.preview) objectUrls.revoke(h.preview);
      held.current.delete(key);
    }
    setFiles((prev) => prev.filter((f) => !gone(f.key)));
  };
  const uploading = files.some((f) => f.status === "uploading");
  useEffect(() => (uploading ? holdPage() : undefined), [uploading]);
  const add = (list: File[]) => {
    const room = MAX_ATTACHMENTS - files.length;
    if (list.length > room) toast.show(t("channel.tooManyFiles", { max: MAX_ATTACHMENTS }), "error");
    for (const file of list.slice(0, Math.max(0, room))) {
      if (!fitsUpload(file)) {
        toast.show(t("files.tooLarge", { name: file.name, max: MAX_UPLOAD_MB }), "error");
        continue;
      }
      const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const update = (patch: Partial<PendingFile>) =>
        setFiles((prev) => prev.map((f) => (f.key === key ? { ...f, ...patch } : f)));
      const picture = previewKind(file.type) === "image" ? file : undefined;
      const preview = picture && (objectUrls.create(picture) ?? undefined);
      setFiles((prev) => [
        ...prev,
        { key, name: file.name, icon: fileIcon(file.name, file.type), size: file.size, preview, status: "uploading" },
      ]);
      const place = channelId ? { channelId, ...(threadId ? { threadId } : {}) } : {};
      const upload = stoppableUpload(api, org.id, file, place, {
        progress: (progress) => update({ progress }),
        waiting: (waiting) => update({ waiting, progress: undefined }),
        done: (saved) => update({ status: "done", ref: { id: saved.id, version: saved.version, title: saved.title } }),
        failed: (error) => {
          update({ status: "failed" });
          failed(error);
        },
      });
      held.current.set(key, { upload, picture, preview });
    }
    focus?.();
  };
  const attached = files.flatMap((f) => (f.status === "done" && f.ref ? [f.ref] : []));
  return {
    attached,
    /** The files as they are now, for a box that draws them its own way (the new-issue form's grid). */
    items: files,
    remove: (key: string) => drop((x) => x === key),
    uploading,
    onFiles: add,
    clear: () => drop(() => true),
    attachments:
      files.length > 0
        ? files.map((f) => (
            <ComposerFile
              key={f.key}
              name={f.name}
              icon={f.icon}
              preview={f.preview}
              detail={formatBytes(i18n.language, f.size)}
              status={f.status}
              progress={f.progress}
              statusLabel={
                f.status === "uploading"
                  ? t(f.waiting ? "channel.sendingOffline" : "channel.uploading")
                  : f.status === "failed"
                    ? t("channel.uploadFailed")
                    : undefined
              }
              removeLabel={t("channel.removeFile", { name: f.name })}
              onRemove={() => drop((x) => x === f.key)}
            />
          ))
        : undefined,
  };
}
