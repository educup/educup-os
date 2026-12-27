import { realpathSync } from "node:fs";

/** Match fs.promises.realpath, which resolves agent folders and file reads. On Windows Bun's
 * ordinary realpathSync can retain an 8.3 alias for an ancestor. The native API expands it.
 * Resolve the directory once before use. Never weaken the subsequent containment check. */
export function canonicalFolder(folder: string) {
  return process.platform === "win32" ? realpathSync.native(folder) : realpathSync(folder);
}
