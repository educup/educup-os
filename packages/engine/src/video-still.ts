import type { BlobStore } from "@agenteschat/adapters";
import { sniffImage } from "./avatars";
import { ValidationError } from "./errors";
import { transcriptKey } from "./file-reader";
import { videoBoxes } from "./image-size";

/**
 * A video's stills: the frames its tile (its first) and its card in the Drive (a moment in) show, as small pictures
 * beside the video's own file, so neither reads the video until someone plays it. No video decoder runs on the server:
 * the browser that uploads the video draws them, or the first one to show a video that has none.
 */
export const STILLS = ["start", "cover"] as const;
export type Still = (typeof STILLS)[number];
export const isStill = (name: unknown): name is Still => STILLS.includes(name as Still);

/** What an app may send of one: its bytes, its pixels, and the widest it is kept. */
export const STILL_LIMITS = { base64Chars: 700_000, maxPixels: 9_000_000, side: 960 } as const;
/** How far a still's proportions may be from its video's: rounding, never another picture. */
const SHAPE_SLACK = 0.05;
/** The longest video a length is kept for: past it, what an app sent is not a length. */
const MAX_MS = 24 * 3600_000;

/** What a version keeps about its video, in the JSON an audio file keeps its wave in. */
export interface VideoRow {
  peaks: number[];
  durationMs: number;
  start?: true;
  cover?: true;
  codec?: string;
}

/** What the apps know of a video before a byte of it: its length, the stills there are, and its codec. */
export interface VideoFacts {
  durationMs: number;
  start?: true;
  cover?: true;
  /** As browsers name it (`avc1.64001f`): whether this one can play it is asked with no byte of it. */
  codec?: string;
}

export const isVideoType = (contentType: string) => contentType.startsWith("video/");

export const videoFactsOf = (row: Partial<VideoRow> | null | undefined): VideoFacts | undefined =>
  row && (row.start || row.cover)
    ? {
        durationMs: row.durationMs ?? 0,
        ...(row.start ? { start: true as const } : {}),
        ...(row.cover ? { cover: true as const } : {}),
        ...(row.codec ? { codec: row.codec } : {}),
      }
    : undefined;

export const stillKey = (blobKey: string, still: Still) => `${blobKey}.${still}.webp`;

/** Everything kept beside a stored version, under names of its own: it goes when the version does. */
export const besideKeys = (blobKey: string) => [
  transcriptKey(blobKey),
  ...STILLS.map((still) => stillKey(blobKey, still)),
];

const invalid = (why: string) => new ValidationError(`This still can't be used: ${why}`, "artifact.still_invalid");

/**
 * A still as the server keeps it: a JPEG, PNG or WebP of the video's own proportions, checked by its bytes, then drawn
 * again as a small WebP, so nothing but its pixels stays.
 */
export async function cleanStill(base64: string, video: { width: number | null; height: number | null }) {
  if (base64.length > STILL_LIMITS.base64Chars) throw invalid("it is too large");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw invalid("it isn't base64");
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  if (!sniffImage(bytes)) throw invalid("it isn't a JPEG, PNG or WebP");
  let size: { width: number; height: number };
  let body: Uint8Array;
  try {
    const picture = new Bun.Image(bytes, { maxPixels: STILL_LIMITS.maxPixels });
    size = await picture.metadata();
    body = await picture
      .resize(STILL_LIMITS.side, STILL_LIMITS.side, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .bytes();
  } catch {
    throw invalid("it can't be read");
  }
  if (video.width && video.height) {
    const off = size.width / size.height / (video.width / video.height);
    if (Math.abs(off - 1) > SHAPE_SLACK) throw invalid("it isn't the video's shape");
  }
  return body;
}

export function cleanLength(durationMs: unknown): number {
  const ms = Math.floor(Number(durationMs));
  // 0: a recording that doesn't say how long it is.
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_MS) throw invalid("its length isn't valid");
  return ms;
}

const hex = (byte: number, width = 2) => byte.toString(16).padStart(width, "0");
const two = (n: number) => String(n).padStart(2, "0");
/** A picture track's entry before its own boxes: its name and size, then its fixed fields. */
const ENTRY_HEAD = 8 + 78;

/**
 * The codec of an MP4's or a MOV's picture, as browsers name it (RFC 6381), from its header (`moov`, alone or in the
 * whole file). A codec with no name of that kind is given by its own four letters. Null when there is none to read.
 */
export function videoCodec(bytes: Uint8Array): string | null {
  const walk = videoBoxes(bytes);
  const moov = walk?.find(0, bytes.length, "moov");
  if (!walk || !moov) return null;
  const { find, boxes, view } = walk;
  for (const [from, to, name] of boxes(moov[0], moov[1])) {
    if (name !== "trak") continue;
    const kind = find(from, to, "mdia", "hdlr");
    if (!kind || view.getUint32(kind[0] + 8) !== 0x76696465) continue; // "vide"
    const table = find(from, to, "mdia", "minf", "stbl", "stsd");
    const [entry] = table ? boxes(table[0] + 8, table[1]) : [];
    if (!entry) return null;
    const [start, end, type] = entry;
    const at = (box: string) => {
      const found = find(start - 8 + ENTRY_HEAD, end, box);
      return found ? bytes.subarray(found[0], found[1]) : null;
    };
    const b = (part: Uint8Array, i: number) => part[i] ?? 0;
    const avc = at("avcC");
    if (avc) return `${type}.${hex(b(avc, 1))}${hex(b(avc, 2))}${hex(b(avc, 3))}`;
    const hevc = at("hvcC");
    if (hevc && hevc.length > 12) {
      const flags = ((b(hevc, 2) << 24) | (b(hevc, 3) << 16) | (b(hevc, 4) << 8) | b(hevc, 5)) >>> 0;
      let turned = 0;
      for (let i = 0; i < 32; i++) if (flags & (1 << i)) turned += 2 ** (31 - i);
      const limits = [...hevc.subarray(6, 12)];
      while (limits.at(-1) === 0) limits.pop();
      const space = ["", "A", "B", "C"][b(hevc, 1) >> 6];
      const tier = b(hevc, 1) & 0x20 ? "H" : "L";
      return [
        type,
        `${space}${b(hevc, 1) & 0x1f}`,
        turned.toString(16).toUpperCase(),
        `${tier}${b(hevc, 12)}`,
        ...limits.map((l) => l.toString(16).toUpperCase()),
      ].join(".");
    }
    const av1 = at("av1C");
    if (av1) {
      const deep = b(av1, 2) & 0x40 ? (b(av1, 2) & 0x20 ? 12 : 10) : 8;
      return `${type}.${b(av1, 1) >> 5}.${two(b(av1, 1) & 0x1f)}${b(av1, 2) & 0x80 ? "H" : "M"}.${two(deep)}`;
    }
    const vp = at("vpcC");
    if (vp) return `${type}.${two(b(vp, 4))}.${two(b(vp, 5))}.${two(b(vp, 6) >> 4)}`;
    return /^[\w-]{4}$/.test(type) ? type : null;
  }
  return null;
}

/** The largest header worth reading for its codec. */
const HEADER_BYTES = 16 * 1024 * 1024;

/** The header of a stored MP4 or MOV, read by its parts: the rest of the video is never read. Null without one. */
export async function storedHeader(store: BlobStore, key: string, size: number): Promise<Uint8Array | null> {
  if (!store.stream) return (await store.get(key))?.body ?? null;
  const part = async (start: number, length: number) => {
    const stream = await store.stream?.(key, { start, end: Math.min(start + length, size) - 1 });
    return stream ? new Uint8Array(await new Response(stream).arrayBuffer()) : null;
  };
  let at = 0;
  // A file for streaming may be many boxes long; its header is among the first ones or the very last.
  for (let i = 0; i < 64 && at + 16 <= size; i++) {
    const head = await part(at, 16);
    if (!head || head.length < 16) return null;
    const view = new DataView(head.buffer, head.byteOffset);
    const type = String.fromCharCode(...head.subarray(4, 8));
    if (i === 0 && type !== "ftyp" && type !== "moov") return null;
    const length = view.getUint32(0) === 1 ? Number(view.getBigUint64(8)) : view.getUint32(0) || size - at;
    if (length < 8) return null;
    if (type === "moov") return length <= HEADER_BYTES ? part(at, length) : null;
    at += length;
  }
  return null;
}
