import type { ArtifactFileContent } from "@agenteschat/client";
import {
  extensionOf,
  fileIcon,
  formatBytes,
  isCodeName,
  isJsonFile,
  isMarkdownFile,
  isOfficePreview,
  MAX_PREVIEW_BYTES,
  previewKind,
} from "@agenteschat/client/lib/files";
import { Button, Icon, KindMark, Spinner, VideoPlayer } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { CodeBlock } from "@/components/CodeBlock";
import { OfficePreview } from "@/components/live/office/OfficePreview";
import { useOrg } from "@/components/org-context";
import { Markdown } from "@/lib/markdown";
import { FileAudio } from "./FileAudio";
import { useFirstPicture, usePageText, usePreviewUrl, useVideoLabels } from "./file-parts";
import { fileSaver } from "./fileSaver";
import { PageView } from "./HtmlFrame";
import { ImageZoom } from "./ImageZoom";
import { markColor } from "./kind-mark";

/** "relatorio.pdf · 1,2 MB" with the type's icon. */
export function FileSummary({ content }: { content: ArtifactFileContent }) {
  const { i18n } = useTranslation();
  return (
    <span className="file-summary">
      <span className="file-summary__icon">
        <Icon name={fileIcon(content.name, content.contentType)} />
      </span>
      <span className="file-summary__text">
        <span className="file-summary__name" title={content.name}>
          {content.name}
        </span>
        <span className="small muted tabular">{formatBytes(i18n.language, content.size)}</span>
      </span>
    </span>
  );
}

/**
 * An uploaded file in the viewer (its name, size and Baixar are in the viewer's header): an inline preview only for
 * raster images and PDF (a blob of exactly that type, never the file's own origin), videos in our player and audio in
 * the voice-message player (a media element never runs the file as a page), an HTML file as a page in the isolated
 * frame an agent's page runs in (ADR 0019), and the text of small text files, read-only (JSON formatted, as a code
 * block reads it, code highlighted, Markdown drawn).
 */
export function FileView({
  content,
  artifactId,
  version,
  title,
  onSwipe,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  title: string;
  /** A picture: a finger's sideways swipe moves to the next or previous one. */
  onSwipe?: ((dir: 1 | -1) => void) | undefined;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  // An Office file is drawn from the server's reading of it (ADR 0198), never from its bytes here.
  const read = previewKind(content.contentType, content.name);
  const kind = isOfficePreview(read) ? null : read;
  // A video or an audio file streams from the download: any size plays. The rest load whole, up to the preview limit.
  const streams = kind === "video" || kind === "audio";
  const canPreview = kind !== null && (streams || content.size <= MAX_PREVIEW_BYTES);
  // A page loads as text (`FilePage`), never as a blob URL of ours.
  const { url, failed } = usePreviewUrl(
    artifactId,
    version,
    content.contentType,
    canPreview && !streams && kind !== "page",
  );
  const first = useFirstPicture(content, artifactId, version);
  const [mediaFailed, setMediaFailed] = useState(false);
  const videoLabels = useVideoLabels();

  // A spreadsheet, a presentation or a Word document the server reads for the apps to draw (ADR 0198).
  if (isOfficePreview(read) && content.size <= MAX_PREVIEW_BYTES) {
    return <OfficePreview artifactId={artifactId} version={version} content={content} title={title} kind={read} />;
  }

  // A video fills the viewer, with its controls.
  if (kind === "video") {
    return (
      <div className="file-view file-view--image">
        {mediaFailed ? (
          <p className="small muted">{t("files.previewFailed")}</p>
        ) : (
          <VideoPlayer
            key={`${artifactId}:${version}`}
            variant="viewer"
            src={api.artifacts.fileUrl(org.id, artifactId, { version })}
            name={content.name}
            labels={videoLabels}
            onFailed={() => setMediaFailed(true)}
            handoff={artifactId}
          />
        )}
      </div>
    );
  }

  // Audio plays in the voice-message player, from the download in parts.
  if (kind === "audio") {
    return (
      <div className="file-view file-view--audio">
        <FileAudio
          artifactId={artifactId}
          version={version}
          content={content}
          size="lg"
          fallback={<p className="small muted">{t("files.previewFailed")}</p>}
        />
      </div>
    );
  }

  // A page is drawn as a page, as an agent's is.
  if (kind === "page" && canPreview) {
    return <FilePage content={content} artifactId={artifactId} version={version} title={title} />;
  }

  // A picture fills the viewer, with its zoom: its stage at once, the picture as soon as its bytes are here.
  if (kind === "image" && canPreview && !failed) {
    return (
      <div className="file-view file-view--image">
        <ImageZoom
          key={`${artifactId}:${version}`}
          src={url}
          first={first}
          alt={t("files.imageAlt", { title })}
          onSwipe={onSwipe}
        />
      </div>
    );
  }
  return (
    <div className={kind === "image" && canPreview ? "file-view file-view--image" : "file-view"}>
      {canPreview && (
        <div className={kind === "pdf" ? "file-view__preview file-view__preview--pdf" : "file-view__preview"}>
          {failed ? (
            <p className="small muted">{t("files.previewFailed")}</p>
          ) : !url ? (
            <span className="row small muted" style={{ gap: 8 }} role="status">
              <Spinner />
              {t("files.previewLoading")}
            </span>
          ) : (
            <iframe className="file-view__pdf" src={url} title={t("files.pdfFrame", { title })} />
          )}
        </div>
      )}
      {kind !== null && !canPreview && (
        <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.tooBigToPreview")} />
      )}
      {kind === null && content.text !== undefined && <FileText content={content} text={content.text} title={title} />}
      {kind === null && content.text === undefined && (
        <NoPreview content={content} artifactId={artifactId} version={version} why={t("files.downloadOnly")} />
      )}
    </div>
  );
}

/**
 * A file with nothing to draw (a .zip, one too big to preview): its own card in the viewer's middle, the kind's mark
 * large, its name, type and size, why there is no preview, and Baixar.
 */
function NoPreview({
  content,
  artifactId,
  version,
  why,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  why: string;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const icon = fileIcon(content.name, content.contentType);
  const ext = extensionOf(content.name).toUpperCase();
  return (
    <div className="file-none">
      <div className="ac-card file-none__card">
        <KindMark className="file-none__mark" color={markColor(icon)} icon={icon} size={56} />
        <p className="file-none__name">{content.name}</p>
        <p className="file-none__meta tabular">
          {[ext, formatBytes(i18n.language, content.size)].filter(Boolean).join(" · ")}
        </p>
        <p className="file-none__why">{why}</p>
        <Button
          icon="download"
          onClick={() => fileSaver.save(api.artifacts.fileUrl(org.id, artifactId, { version }), content.name)}
        >
          {t("artifacts.download")}
        </Button>
      </div>
    </div>
  );
}

/** An HTML file in the viewer: the page as soon as its text is here. */
function FilePage({
  content,
  artifactId,
  version,
  title,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  title: string;
}) {
  const { t } = useTranslation();
  const { html, failed } = usePageText(content, artifactId, version, true);
  if (html !== null) return <PageView html={html} title={title} />;
  return (
    <div className="file-view">
      {failed ? (
        <p className="small muted">{t("files.previewFailed")}</p>
      ) : (
        <span className="row small muted" style={{ gap: 8 }} role="status">
          <Spinner />
          {t("files.previewLoading")}
        </span>
      )}
    </div>
  );
}

/** A small text file's text: JSON formatted and code highlighted as a code block reads them, Markdown drawn. */
function FileText({ content, text, title }: { content: ArtifactFileContent; text: string; title: string }) {
  if (isJsonFile(content.name, content.contentType)) return <CodeBlock lang="json" text={text} />;
  if (isMarkdownFile(content.name, content.contentType))
    return (
      <div className="file-view__doc">
        <Markdown source={text} title={title} />
      </div>
    );
  if (isCodeName(content.name)) return <CodeBlock lang={extensionOf(content.name)} text={text} />;
  return (
    <pre className="file-view__text">
      <code>{text}</code>
    </pre>
  );
}
