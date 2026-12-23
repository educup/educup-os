import type { ArtifactFileContent } from "@agenteschat/client";
import { useArtifactBlob } from "@agenteschat/client";
import { hasThumbnail, previewType } from "@agenteschat/client/lib/files";
import { Tip, VideoPlayer, type VideoPlayerLabels } from "@agenteschat/ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { objectUrls } from "@/lib/object-urls";
import { useHeadReadAhead } from "@/lib/video-head";
import { drawsStills, frameOf, giveStill, playsVideo } from "@/lib/video-stills";
import type { FirstPicture } from "./ImageZoom";

/*
 * What a card draws a file from: its bytes as a picture's address, a page's text, a video. The view of a whole file, with
 * every kind's own (`FileView`), comes with the viewer.
 */

/** The video player's words in the active language. */
export function useVideoLabels(): VideoPlayerLabels {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      play: t("files.video.play"),
      pause: t("files.video.pause"),
      replay: t("files.video.replay"),
      seek: t("files.video.seek"),
      volume: t("files.video.volume"),
      mute: t("files.video.mute"),
      unmute: t("files.video.unmute"),
      speed: (speed: number) => t("files.video.speed", { speed }),
      fullscreen: t("files.video.fullscreen"),
      exitFullscreen: t("files.video.exitFullscreen"),
      open: t("files.video.open"),
    }),
    [t],
  );
}

/** Images up to this size get a thumbnail in the chat card (bigger ones only in the viewer). */
export const MAX_THUMB_BYTES = 8 * 1024 * 1024;

/** The blob of a previewable file as an object URL of exactly the allowed type (null until loaded). */
export function usePreviewUrl(artifactId: string, version: number, contentType: string, enabled: boolean) {
  const { org } = useOrg();
  const blob = useArtifactBlob(org.id, artifactId, version, enabled);
  const [made, setMade] = useState<{ url: string | null; of: Blob } | null>(null);
  useEffect(() => {
    if (!blob.data) return;
    // Exactly the allowed type, whatever the server or the bytes say.
    const typed = new Blob([blob.data], { type: previewType(contentType) });
    const next = objectUrls.create(typed);
    setMade({ url: next, of: blob.data });
    return () => {
      if (next) objectUrls.revoke(next);
    };
  }, [blob.data, contentType]);
  // Never the last file's while the next one's bytes are on their way.
  return { url: made && made.of === blob.data ? made.url : null, failed: blob.isError };
}

/** Below this a picture arrives about as soon as a sharper small copy of it would. */
const SMALL_PICTURE_BYTES = 200 * 1024;

/**
 * A picture's small copies for the viewer to show until the picture is here (`ImageZoom`'s `first`): the tile's, which
 * the browser has, then one sharp enough for the stage. Undefined where the server makes none or its size isn't known.
 */
export function useFirstPicture(
  content: ArtifactFileContent,
  artifactId: string,
  version: number,
): FirstPicture | undefined {
  const { org } = useOrg();
  const api = useApi();
  const { width, height, contentType, size } = content;
  return useMemo(() => {
    if (!width || !height || !hasThumbnail(contentType)) return undefined;
    const widths = size > SMALL_PICTURE_BYTES ? ([480, 960] as const) : ([480] as const);
    return {
      srcs: widths.map((w) => api.artifacts.thumbUrl(org.id, artifactId, { version, width: w })),
      width,
      height,
    };
  }, [api, org.id, artifactId, version, contentType, size, width, height]);
}

/**
 * An HTML file's text, to draw it as a page: what the server kept (a small file), else the download, read once per
 * version (null until here).
 */
export function usePageText(content: ArtifactFileContent, artifactId: string, version: number, enabled: boolean) {
  const { org } = useOrg();
  const kept = content.text;
  const blob = useArtifactBlob(org.id, artifactId, version, enabled && kept === undefined);
  const [read, setRead] = useState<string | null>(null);
  useEffect(() => {
    setRead(null);
    if (!blob.data) return;
    let live = true;
    void blob.data.text().then((text) => {
      if (live) setRead(text);
    });
    return () => {
      live = false;
    };
  }, [blob.data]);
  return { html: kept ?? read, failed: kept === undefined && blob.isError };
}

/**
 * A video on a chat message: our player in the tile's one box, played right there in parts (it starts at once,
 * whatever its size); its corner group opens the viewer, then the caller's actions; `tip`, its name and size, on hover
 * or the keys' focus, as a picture's. One this browser can't play (a codec it lacks) shows `fallback` instead, the
 * file's tile.
 */
export function FileVideo({
  content,
  artifactId,
  version,
  onOpen,
  actions,
  fallback,
  tip,
  ratio,
  pending = false,
}: {
  content: ArtifactFileContent;
  artifactId: string;
  version: number;
  onOpen: () => void;
  actions?: ReactNode;
  fallback: ReactNode;
  tip?: string;
  /** Its width over its height, when the server read them (`pictureRatio`): the tile's shape before it loads. */
  ratio?: number | undefined;
  /** Its details are on their way, and say whether its first frame is kept: the video isn't read before them. */
  pending?: boolean;
}) {
  const { org } = useOrg();
  const api = useApi();
  const [failed, setFailed] = useState(false);
  const labels = useVideoLabels();
  const facts = content.video;
  /** Its first frame, read here because nobody had drawn it: kept for whoever sees it next. */
  const give = (v: HTMLVideoElement) => {
    const seconds = v.duration;
    void frameOf(v).then((picture) => giveStill(api, org.id, artifactId, version, "start", seconds, picture));
  };
  const kept = facts?.start && playsVideo(content.contentType, facts) ? facts : undefined;
  const src = api.artifacts.fileUrl(org.id, artifactId, { version });
  const tile = useRef<HTMLDivElement>(null);
  // A tile that shows its kept frame reads nothing of the video: a finger's press would wait for all of it.
  useHeadReadAhead(tile, kept && !failed ? { url: src, size: content.size, seconds: kept.durationMs / 1000 } : null);
  if (failed) return <>{fallback}</>;
  return (
    <div ref={tile} className="artifact-tile" data-kind="video">
      <Tip className="artifact-tile__tip" tip={tip} look="ac-msg__tip">
        <VideoPlayer
          src={src}
          name={content.name}
          ratio={ratio}
          labels={labels}
          onOpen={onOpen}
          actions={actions}
          onFailed={() => setFailed(true)}
          handoff={artifactId}
          poster={kept && api.artifacts.stillUrl(org.id, artifactId, { version, of: "start" })}
          length={kept && kept.durationMs / 1000}
          pending={pending}
          onFirstFrame={facts?.start || !drawsStills() ? undefined : give}
        />
      </Tip>
    </div>
  );
}
