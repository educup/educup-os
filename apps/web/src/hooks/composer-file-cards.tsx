import { formatBytes } from "@agenteschat/client/lib/files";
import { ComposerFile } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { PdfCover } from "@/components/artifacts/PdfCover";
import type { PendingFile } from "./useFileDraft";

/** A composer's waiting files as its cards: what each one shows, where its way up stands, and Try again where it failed. */
export function composerFileCards(
  files: readonly PendingFile[],
  { t, locale, remove }: { t: TFunction; locale: string; remove: (key: string) => void },
): ReactNode[] | undefined {
  if (files.length === 0) return undefined;
  return files.map((f) => (
    <ComposerFile
      key={f.key}
      name={f.name}
      preview={f.preview}
      video={f.media?.kind === "video" ? f.media.url : undefined}
      page={f.media?.kind === "pdf" ? <PdfCover src={f.media.url} label={f.name} fallback={null} /> : undefined}
      detail={formatBytes(locale, f.size)}
      status={f.status}
      progress={f.progress}
      statusLabel={
        f.status === "uploading"
          ? t(f.ref ? "common.loading" : f.waiting ? "channel.sendingOffline" : "channel.fileUploading")
          : f.status === "failed"
            ? t("channel.fileNotSent")
            : undefined
      }
      removeLabel={t("channel.removeFile", { name: f.name })}
      onRemove={() => remove(f.key)}
      onRetry={f.status === "failed" ? f.again : undefined}
      retryLabel={t("channel.retrySend")}
    />
  ));
}
