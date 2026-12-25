export { imageSize } from "@agenteschat/ui/image-size";

/**
 * An MP4's or a MOV's boxes, or null for anything else. The boxes are walked by their sizes, never read through. Each
 * one is [start of its contents, its end, its type].
 */
export function videoBoxes(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = (i: number) =>
    String.fromCharCode(bytes[i] ?? 0, bytes[i + 1] ?? 0, bytes[i + 2] ?? 0, bytes[i + 3] ?? 0);
  if (bytes.length < 16 || (type(4) !== "ftyp" && type(4) !== "moov")) return null;
  const boxes = function* (from: number, to: number): Generator<[number, number, string]> {
    let i = from;
    while (i + 8 <= to) {
      let size = view.getUint32(i);
      let head = 8;
      if (size === 1) {
        if (i + 16 > to) return;
        size = Number(view.getBigUint64(i + 8));
        head = 16;
      } else if (size === 0) size = to - i;
      if (size < head || i + size > to) return;
      yield [i + head, i + size, type(i + 4)];
      i += size;
    }
  };
  /** The first box named by each step of `path`, one inside the other. */
  const find = (from: number, to: number, ...path: string[]): [number, number, string] | null => {
    const [name, ...rest] = path;
    for (const box of boxes(from, to))
      if (box[2] === name) return rest.length > 0 ? find(box[0], box[1], ...rest) : box;
    return null;
  };
  return { view, boxes, find };
}

/**
 * A video's width and height as it shows (MP4 and MOV: its first picture track's header, turned a quarter when the
 * track is), so its tile in a conversation has its shape before it loads. The header may sit after the picture data
 * (a file not written for streaming).
 */
export function videoSize(bytes: Uint8Array): { width: number; height: number } | null {
  const walk = videoBoxes(bytes);
  if (!walk) return null;
  const { view, boxes, find } = walk;
  const moov = find(0, bytes.length, "moov");
  if (!moov) return null;
  for (const [start, end, name] of boxes(moov[0], moov[1])) {
    if (name !== "trak") continue;
    const tkhd = find(start, end, "tkhd");
    if (!tkhd) continue;
    // Version 1 has 64-bit times, 12 bytes more before the matrix. The size, in 16.16 fixed point, ends the box.
    const matrix = tkhd[0] + 4 + (bytes[tkhd[0]] === 1 ? 32 : 20) + 16;
    if (matrix + 44 > tkhd[1]) continue;
    const width = Math.round(view.getUint32(matrix + 36) / 65536);
    const height = Math.round(view.getUint32(matrix + 40) / 65536);
    // A sound track has no size.
    if (!width || !height || width > 100_000 || height > 100_000) continue;
    // A phone's portrait video is often stored landscape with a quarter turn: its matrix's a and d are zero.
    const turned = view.getInt32(matrix) === 0 && view.getInt32(matrix + 16) === 0;
    return turned ? { width: height, height: width } : { width, height };
  }
  return null;
}

/** A picture's size for a file's card in a message (`ArtifactLink`): only when both are known. */
export const pictureSize = (v: { width?: number | null; height?: number | null }) =>
  v.width && v.height ? { width: v.width, height: v.height } : {};

/** The most of a video's `moov` box read for its size: hours of film stay under it. */
const MOOV_BYTES = 32 * 1024 * 1024;

/**
 * `videoSize` of a file too big to hold, read a few bytes at a time: a camera writes `moov` after all its film, so the
 * boxes before it are stepped over by their sizes. `read` answers bytes `start` to `end`, both included.
 */
export async function videoSizeIn(
  read: (start: number, end: number) => Promise<Uint8Array>,
  size: number,
): Promise<{ width: number; height: number } | null> {
  // A file has a handful of boxes at its top; one cut into fragments has its `moov` before them.
  for (let at = 0, box = 0; at + 16 <= size && box < 32; box++) {
    const head = await read(at, at + 15);
    if (head.length < 16) return null;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const type = String.fromCharCode(...head.subarray(4, 8));
    if (box === 0 && type !== "ftyp" && type !== "moov") return null;
    const short = view.getUint32(0);
    const length = short === 1 ? Number(view.getBigUint64(8)) : short === 0 ? size - at : short;
    if (length < 8 || at + length > size) return null;
    if (type === "moov") return length > MOOV_BYTES ? null : videoSize(await read(at, at + length - 1));
    at += length;
  }
  return null;
}
