import { keys } from "@agenteschat/client";
import { stillAt, videoClock } from "@agenteschat/client/lib/files";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import { objectUrls } from "@/lib/object-urls";

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the frame at the video's moment is there to draw. */
const HAVE_CURRENT_DATA = 2;
/** Covers that read their video at once: the others wait, so the first ones show soon and the pictures aren't slowed. */
const AT_ONCE = 2;
/** A cover that hasn't drawn by then lets the next one start. */
const TURN_MS = 8_000;
/** The widest a still is kept: a card's width on a high-density screen. */
const STILL_PX = 640;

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

interface Still {
  picture: Blob;
  length: number;
}

/**
 * The frame a video stands at, as a small picture. Only in Chromium, which goes on reading some 2 MB of a video it was
 * asked one frame of: with the picture kept, the video is let go. Null elsewhere, and where it can't be drawn.
 */
async function stillOf(v: HTMLVideoElement): Promise<Blob | null> {
  if (!("userAgentData" in navigator) || !v.videoWidth) return null;
  const scale = Math.min(1, STILL_PX / Math.max(v.videoWidth, v.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(v.videoWidth * scale);
  canvas.height = Math.round(v.videoHeight * scale);
  try {
    canvas.getContext("2d")?.drawImage(v, 0, 0, canvas.width, canvas.height);
    return await new Promise((made) => canvas.toBlob(made, "image/webp", 0.8));
  } catch {
    return null;
  }
}

/**
 * A video's cover: its frame a moment in (`stillAt`, the one the phone's card shows), drawn by the browser from the
 * download in parts (its header and that frame, never the whole file), and its length on the tag, as the chat's tile
 * shows it (the card's kind already says it is a video). The frame fades in over its type's tile once drawn; the tile
 * stays alone when this browser can't play it. It never plays here: a click opens the viewer, as a picture's does.
 * The frame is kept with the app's other answers (in memory, forgotten with them), so the card seen again reads nothing.
 */
export function VideoCover({ id, version, fallback }: { id: string; version: number; fallback: ReactNode }) {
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
  if (failed) return fallback;
  // Shown once the frame it went to is there, never one on the way (the first is often black).
  const settle = async (v: HTMLVideoElement) => {
    if (v.seeking || v.readyState < HAVE_CURRENT_DATA || drawn) return;
    setDrawn(true);
    const small = await stillOf(v);
    if (small) client.setQueryData<Still>(key, { picture: small, length: v.duration });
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
      {seconds > 0 && Number.isFinite(seconds) && <span className="drive-pv__tag tabular">{videoClock(seconds)}</span>}
    </>
  );
}
