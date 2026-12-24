import { keys, type VideoFacts } from "@agenteschat/client";
import { stillAt, videoClock } from "@agenteschat/client/lib/files";
import { Icon, useNearScreen } from "@agenteschat/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { objectUrls } from "@/lib/object-urls";
import { drawsStills, frameOf, giveStill, playsVideo } from "@/lib/video-stills";

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the frame at the video's moment is there to draw. */
const HAVE_CURRENT_DATA = 2;
/** Covers that read their video at once: the others wait, so the first ones show soon and the pictures aren't slowed. */
const AT_ONCE = 2;
/** A cover that hasn't drawn by then lets the next one start. */
const TURN_MS = 8_000;

const line: (() => void)[] = [];
let reading = 0;
function next() {
  while (reading < AT_ONCE && line.length > 0) {
    reading++;
    line.shift()?.();
  }
}

/** Whether it is this cover's turn to read its video (`AT_ONCE`), and how it says it is done. */
function useTurn(wanted: boolean) {
  const [turn, setTurn] = useState<{ done: () => void } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let state: "waiting" | "reading" | "done" = "waiting";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (state === "reading") {
        reading--;
        clearTimeout(timer);
      }
      state = "done";
      next();
    };
    const start = () => {
      state = "reading";
      timer = setTimeout(done, TURN_MS);
      setTurn({ done });
    };
    line.push(start);
    next();
    return () => {
      const at = line.indexOf(start);
      if (at >= 0) line.splice(at, 1);
      done();
    };
  }, [wanted]);
  return turn;
}

/** Out of the page, a video goes on loading until it is thrown away: it is told to stop. */
const letGo = (v: HTMLVideoElement | null) => () =>
  queueMicrotask(() => {
    if (!v || v.isConnected) return;
    v.removeAttribute("src");
    v.load();
  });

interface CoverProps {
  id: string;
  version: number;
  /** What stands there until the frame is drawn, and alone when it can't be. */
  fallback: ReactNode;
  /** In a message's album: how long it is on the play mark, which stands there from the start. */
  album?: boolean;
}

/** How long the video is: on the album's play mark, else on the card's tag once known. */
function Length({ seconds, album }: { seconds: number; album?: boolean }) {
  if (album)
    return (
      <span className="artifact-tile__duration tabular">
        <Icon name="play" size={14} />
        {seconds > 0 ? videoClock(seconds) : null}
      </span>
    );
  return seconds > 0 ? <span className="drive-pv__tag tabular">{videoClock(seconds)}</span> : null;
}

/** A video among a message's photos (`MessageFileCards`), read once its tile nears the screen. */
export function AlbumVideo(video: Omit<Parameters<typeof VideoCover>[0], "fallback" | "album">) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useNearScreen(ref);
  return (
    <div className="artifact-tile__video" ref={ref} aria-hidden="true">
      {seen ? <VideoCover {...video} album fallback={null} /> : <Length seconds={0} album />}
    </div>
  );
}

interface Still {
  picture: Blob;
  length: number;
}

/**
 * A video's cover: its frame a moment in (`stillAt`, the one the phone's card shows), drawn by the browser from the
 * download in parts (its header and that frame, never the whole file), and its length on the tag, as the chat's tile
 * shows it (the card's kind already says it is a video). The frame fades in over its type's tile once drawn; the tile
 * stays alone when this browser can't play it. It never plays here: a click opens the viewer, as a picture's does.
 * The server keeps that frame once a browser has drawn it (`facts.cover`), and then nothing of the video is read.
 */
export function VideoCover({
  contentType,
  facts,
  ...video
}: CoverProps & {
  contentType: string;
  facts: VideoFacts | undefined;
}) {
  const [lost, setLost] = useState(false);
  if (!facts?.cover || lost || !playsVideo(contentType, facts)) return <DrawnCover {...video} kept={facts?.cover} />;
  return <KeptCover {...video} length={facts.durationMs / 1000} onLost={() => setLost(true)} />;
}

/** The frame the server keeps. */
function KeptCover({
  id,
  version,
  length,
  onLost,
  fallback,
  album,
}: CoverProps & {
  length: number;
  onLost: () => void;
}) {
  const { org } = useOrg();
  const api = useApi();
  const [drawn, setDrawn] = useState(false);
  return (
    <>
      {fallback}
      <img
        className="drive-pv__video"
        data-drawn={drawn || undefined}
        src={api.artifacts.stillUrl(org.id, id, { version, of: "cover" })}
        alt=""
        decoding="async"
        onLoad={() => setDrawn(true)}
        onError={onLost}
      />
      <Length seconds={length} album={album} />
    </>
  );
}

/**
 * The frame read from the video here, and given to the server for whoever sees it next. It is kept with the app's other
 * answers too (in memory, forgotten with them), so the card seen again reads nothing, and the video is let go: Chromium
 * goes on reading some 2 MB of one it was asked a frame of.
 */
function DrawnCover({
  id,
  version,
  kept,
  fallback,
  album,
}: CoverProps & {
  kept: true | undefined;
}) {
  const { org } = useOrg();
  const api = useApi();
  const client = useQueryClient();
  const key = [...keys.artifactBlob(org.id, id, version), "still"];
  const { data: still } = useQuery<Still>({ queryKey: key, enabled: false, staleTime: Number.POSITIVE_INFINITY });
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  const [length, setLength] = useState(0);
  const [picture, setPicture] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const turn = useTurn(!still && !failed);
  useEffect(() => {
    if (!still) return;
    const url = objectUrls.create(still.picture);
    setPicture(url);
    return () => {
      if (url) objectUrls.revoke(url);
    };
  }, [still]);
  if (failed) return album ? <Length seconds={0} album /> : fallback;
  // Shown once the frame it went to is there, never one on the way (the first is often black).
  const settle = async (v: HTMLVideoElement) => {
    if (v.seeking || v.readyState < HAVE_CURRENT_DATA || drawn) return;
    setDrawn(true);
    const small = drawsStills() ? await frameOf(v) : null;
    if (small) {
      client.setQueryData<Still>(key, { picture: small, length: v.duration });
      if (!kept) void giveStill(api, org.id, id, version, "cover", v.duration, small);
    }
    turn?.done();
  };
  const seconds = still?.length ?? length;
  return (
    <>
      {fallback}
      {turn && !shown && (
        <video
          className="drive-pv__video"
          data-drawn={drawn || undefined}
          // `#t`: Safari draws no frame before it plays otherwise (as the chat's tile).
          src={`${api.artifacts.fileUrl(org.id, id, { version })}#t=0.001`}
          preload="metadata"
          muted
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          tabIndex={-1}
          ref={letGo}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            // A recording with no length in its header (a browser's own WebM) keeps its first frame.
            if (!Number.isFinite(v.duration)) return;
            setLength(v.duration);
            const at = stillAt(v.duration);
            if (at > v.currentTime) v.currentTime = at;
          }}
          onLoadedData={(e) => void settle(e.currentTarget)}
          onSeeked={(e) => void settle(e.currentTarget)}
          onCanPlay={(e) => void settle(e.currentTarget)}
          onError={() => {
            turn.done();
            setFailed(true);
          }}
        />
      )}
      {picture && <img className="drive-pv__video" data-drawn src={picture} alt="" onLoad={() => setShown(true)} />}
      <Length seconds={Number.isFinite(seconds) ? seconds : 0} album={album} />
    </>
  );
}
