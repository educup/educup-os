/** The widths a picture is made small to: a face, a conversation's tile, a lone picture on a high-density screen. */
export const THUMB_WIDTHS = [96, 480, 960] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];

/** Formats made small; a GIF keeps its animation as it is, anything else shows as the file it is. */
const THUMB_FORMATS = new Set(["jpeg", "png", "webp"]);
/** Bigger pictures aren't decoded here: their pixels alone would take hundreds of MB. */
const MAX_PIXELS = 50_000_000;
/** At once per process: a photo's pixels take ~4 bytes each while it decodes. */
const MAX_RUNNING = 2;
/** Bytes of small pictures kept per process (some 500 photos in two sizes), the least recently asked for dropped first. */
const MAX_KEPT_BYTES = 32 * 1024 * 1024;
/** Pictures waiting to be made: past this, one that only just arrived waits for its first view instead. */
const MAX_AHEAD = 8;

const kept = new Map<string, Uint8Array>();
let keptBytes = 0;
/** What is being made now: whoever asks for the same picture meanwhile waits for it, and it is decoded once. */
const making = new Map<string, Promise<Uint8Array | null>>();
let running = 0;
const queue: (() => void)[] = [];

const idOf = (key: string, width: ThumbWidth) => `${key}:${width}`;

function keep(id: string, small: Uint8Array) {
  keptBytes += small.byteLength - (kept.get(id)?.byteLength ?? 0);
  kept.delete(id);
  kept.set(id, small);
  for (const [oldest, bytes] of kept) {
    if (keptBytes <= MAX_KEPT_BYTES) return;
    kept.delete(oldest);
    keptBytes -= bytes.byteLength;
  }
}

/**
 * A picture made at most `width` wide and high (never larger than it is), as WebP, its EXIF orientation applied; null
 * for what isn't a JPEG, PNG or WebP this server can decode. `key` names where the bytes are stored (a store and its
 * key, unique per write), never their hash: a workspace's own bucket can change the bytes behind a key, and a hash
 * key would then serve them to another workspace's file with the same hash. The same file asked for again, by anyone
 * who may read it, is made once. A width whose larger copy is here is made from that one, not from the photo again.
 * Decoding runs off the event loop (`Bun.Image`'s worker thread).
 */
export function thumbnail(key: string, width: ThumbWidth, read: () => Promise<Uint8Array>): Promise<Uint8Array | null> {
  const id = idOf(key, width);
  const hit = kept.get(id);
  if (hit) {
    keep(id, hit);
    return Promise.resolve(hit);
  }
  const under = making.get(id);
  if (under) return under;
  const made = make(key, width, read).finally(() => making.delete(id));
  making.set(id, made);
  return made;
}

/**
 * The small copies of a picture that just arrived, made before anyone asks: the people it is sent to see it at once.
 * Nothing waits for it, and it gives way when many are being made (they are made on their first view, as ever).
 */
export async function thumbnailAhead(key: string, read: () => Promise<Uint8Array>) {
  if (queue.length >= MAX_AHEAD) return;
  if (await thumbnail(key, 960, read)) await thumbnail(key, 480, read);
}

/** The next larger copy of `key`, here or on its way. */
async function larger(key: string, width: ThumbWidth) {
  for (const w of THUMB_WIDTHS) {
    if (w <= width) continue;
    const copy = kept.get(idOf(key, w)) ?? (await making.get(idOf(key, w)));
    if (copy) return copy;
  }
  return null;
}

async function make(key: string, width: ThumbWidth, read: () => Promise<Uint8Array>) {
  const from = await larger(key, width);
  if (running >= MAX_RUNNING) await new Promise<void>((go) => queue.push(go));
  running++;
  try {
    const image = new Bun.Image(from ?? (await read()), { maxPixels: MAX_PIXELS });
    if (!THUMB_FORMATS.has((await image.metadata()).format)) return null;
    const small = await image
      .resize(width, width, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 78 })
      .bytes();
    keep(idOf(key, width), small);
    return small;
  } catch {
    // Not a picture after all, a broken one, or too many pixels: the app shows the file's own tile.
    return null;
  } finally {
    running--;
    queue.shift()?.();
  }
}
