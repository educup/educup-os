import type { ApiClient, VideoFacts, VideoStills } from "@agenteschat/client";
import { stillAt } from "@agenteschat/client/lib/files";
import { objectUrls } from "./object-urls";

/** The widest a still is drawn: a tile's or a card's width on a high-density screen. */
const STILL_PX = 960;
/** An upload waits this long for its stills, then goes without them: the first browser to show the video draws them. */
const WAIT_MS = 1_500;

/**
 * Whether this browser draws stills: Chromium, which goes on reading some 2 MB of a video it was asked one frame of,
 * and whose frames are known to be there to copy once it says so.
 */
export const drawsStills = () => typeof navigator !== "undefined" && "userAgentData" in navigator;

/** The frame a video stands at, as a small WebP; null when it can't be copied. */
export async function frameOf(v: HTMLVideoElement): Promise<Blob | null> {
  if (!v.videoWidth || !v.videoHeight) return null;
  const scale = Math.min(1, STILL_PX / Math.max(v.videoWidth, v.videoHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(v.videoWidth * scale);
  canvas.height = Math.round(v.videoHeight * scale);
  try {
    canvas.getContext("2d")?.drawImage(v, 0, 0, canvas.width, canvas.height);
    return await new Promise((made) => canvas.toBlob(made, "image/webp", 0.82));
  } catch {
    return null;
  }
}

/** A blob as base64, as the server takes a still. */
export async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 32_768) text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(text);
}

/** A length in whole milliseconds, never a second more than its clock says; 0 for one the video doesn't tell. */
export const lengthMs = (seconds: number) => (Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 1000) : 0);

/** The next `event` of a video, or that it failed or took too long. */
function heard(v: HTMLVideoElement, event: string, until: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const over = { once: true, signal: until };
    v.addEventListener(event, () => resolve(), over);
    v.addEventListener("error", () => reject(new Error("the video can't be read")), over);
    until.addEventListener("abort", () => reject(new Error("too slow")), { once: true });
  });
}

/**
 * The stills of a video about to be uploaded, read from the file itself: its first frame, as its tile shows it, and
 * one a moment in, as its card in the Drive does. Null when this browser can't draw them in time.
 */
export async function stillsOfFile(file: File): Promise<VideoStills | null> {
  if (!drawsStills()) return null;
  const url = objectUrls.create(file);
  if (!url) return null;
  const v = document.createElement("video");
  const until = AbortSignal.timeout(WAIT_MS);
  let stills: VideoStills | null = null;
  try {
    v.muted = true;
    v.preload = "auto";
    const loaded = heard(v, "loadeddata", until);
    v.src = `${url}#t=0.001`;
    await loaded;
    const start = await frameOf(v);
    if (!start) return null;
    stills = { start: await base64Of(start), durationMs: lengthMs(v.duration) };
    const at = Number.isFinite(v.duration) ? stillAt(v.duration) : 0;
    if (at > v.currentTime) {
      const there = heard(v, "seeked", until);
      v.currentTime = at;
      await there;
    }
    const cover = await frameOf(v);
    if (cover) stills = { ...stills, cover: await base64Of(cover) };
  } catch {
    // What there is by now goes with the file.
  } finally {
    v.removeAttribute("src");
    v.load();
    objectUrls.revoke(url);
  }
  return stills;
}

const given = new Set<string>();

/**
 * Gives a video that has none the still it stands at here, for everyone who sees it next. Once per file, and quietly:
 * someone else's may have come first, or this person may only look.
 */
export async function giveStill(
  api: ApiClient,
  orgId: string,
  id: string,
  version: number,
  of: "start" | "cover",
  seconds: number,
  picture: Blob | null,
) {
  const key = `${id}:${version}:${of}`;
  if (!picture || given.has(key)) return;
  given.add(key);
  await api.artifacts
    .setStills(orgId, id, version, { [of]: await base64Of(picture), durationMs: lengthMs(seconds) })
    .catch(() => undefined);
}

let asked: HTMLVideoElement | null = null;
/**
 * Whether this browser says it plays the video, by the codec its facts name. A video it can't play shows as a file, as
 * it does once its header is read: its still never promises more. One whose codec nobody knows is asked its header.
 */
export function playsVideo(contentType: string, video: Pick<VideoFacts, "codec">): boolean {
  asked ??= document.createElement("video");
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  // A `.mov` holds what an `.mp4` does, and browsers only answer for the second.
  if (video.codec) return asked.canPlayType(`video/mp4; codecs="${video.codec}"`) !== "";
  return type === "video/webm" && asked.canPlayType(type) !== "";
}
