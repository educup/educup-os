import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const files = new WeakMap<Uint8Array, string>();

/**
 * A file's bytes without holding them: the file mapped into memory, whose pages the system reads as they are needed
 * and takes back when it wants the room. For a file nobody else writes, that stays until the bytes are done with.
 * Where files can't be mapped (Windows) they are read.
 */
export function fileBytes(path: string): Uint8Array {
  const bytes = process.platform === "win32" ? new Uint8Array(readFileSync(path)) : Bun.mmap(path, { shared: false });
  files.set(bytes, path);
  return bytes;
}

/** The file these very bytes are (`fileBytes`), to send it instead: a request's body made of bytes is copied whole. */
export const fileBehind = (bytes: Uint8Array): string | undefined => files.get(bytes);

/** Hashed at a time: some 10 ms. */
const SLICE = 8 * 1024 * 1024;

/** The SHA-256 (hex) of bytes that may be many: in slices, with whatever else waits on this thread let in between. */
export async function sha256Of(bytes: Uint8Array): Promise<string> {
  const hash = createHash("sha256");
  for (let at = 0; at < bytes.byteLength; at += SLICE) {
    if (at > 0) await new Promise<void>((next) => setImmediate(next));
    hash.update(bytes.subarray(at, at + SLICE));
  }
  return hash.digest("hex");
}
