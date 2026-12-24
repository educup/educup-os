import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { type BlobStore, StorageError } from "./blob";

/** A write still under way (or cut short) beside the file it becomes: never an object, never listed. */
const PART = /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.part$/;

/**
 * Writes `data` at `path` whole or not at all: into a file of its own beside it, flushed to the disk, then renamed over
 * it (atomic in one folder), the folder flushed too. A write cut short leaves the file there as it was, and its
 * `.part`, which nothing reads or lists (a folder's `deletePrefix` takes it).
 */
async function writeWhole(path: string, data: Uint8Array | string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const part = `${path}.${randomUUID()}.part`;
  try {
    const file = await open(part, "w", 0o600);
    try {
      await file.writeFile(data, { signal });
      signal?.throwIfAborted();
      await file.sync();
    } finally {
      await file.close();
    }
    signal?.throwIfAborted();
    await rename(part, path);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
  // The rename itself on the disk: where a folder can't be opened for it (Windows), the rename stands as is.
  const folder = await open(dirname(path), "r").catch(() => null);
  if (folder)
    await folder
      .sync()
      .catch(() => undefined)
      .finally(() => folder.close());
}

/**
 * Platform storage in a folder on this server's disk (`FILES_DIR`), for a
 * self-hosted server without a bucket. Each object is the file at its key,
 * with its content type in a `.type` file beside it (no stored key ends in
 * `.type`). Each of the two is written whole or not at all (`writeWhole`): a
 * write cut short never leaves part of a file where an object was, even one
 * written again over itself. Cut short between the two, a new object has one of
 * them: `get` finds nothing there, and `list` still names the key, so a clean
 * that deletes what no row names takes it too. Can't sign URLs: downloads are
 * streamed by the server after its checks.
 */
export function createDiskBlobStore(root: string): BlobStore {
  const base = resolve(root);
  // Parts of some keys come from people (skill file paths): no key reaches outside the folder.
  const pathOf = (key: string) => {
    const path = resolve(base, key);
    if (!path.startsWith(`${base}${sep}`)) throw new Error(`blob key outside the files folder: ${key}`);
    return path;
  };
  const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "");
  /** The folder of an upload in parts, beside where its file goes: `data`, `type`, and a `p<number>` per part kept. */
  const partsOf = (key: string) => `${pathOf(key)}.parts`;
  const gone = (error: unknown) => (missing(error) ? new StorageError("not_found", "no such upload") : error);
  const NUMBERED = /^p(\d+)$/;
  return {
    kind: "disk",
    parts: {
      async start(key, { contentType }) {
        const folder = partsOf(key);
        await mkdir(folder, { recursive: true, mode: 0o700 });
        await writeFile(join(folder, "type"), contentType, { mode: 0o600 });
        await writeFile(join(folder, "data"), "", { mode: 0o600 });
        return "disk";
      },
      // Each part goes straight to its place in the one file, so finishing is a rename however big the file is.
      async put({ key, partSize }, number, body) {
        const folder = partsOf(key);
        try {
          const file = await open(join(folder, "data"), "r+");
          try {
            for (let done = 0; done < body.byteLength; ) {
              const at = (number - 1) * partSize + done;
              done += (await file.write(body, done, body.byteLength - done, at)).bytesWritten;
            }
          } finally {
            await file.close();
          }
          // Named only once its bytes are written: what `list` reads.
          await writeFile(join(folder, `p${number}`), String(body.byteLength), { mode: 0o600 });
        } catch (error) {
          throw gone(error);
        }
      },
      async signedUrl() {
        return null;
      },
      async list({ key }) {
        const folder = partsOf(key);
        try {
          const numbers = (await readdir(folder)).flatMap((name) => NUMBERED.exec(name)?.[1] ?? []).map(Number);
          numbers.sort((a, b) => a - b);
          const sizes = await Promise.all(numbers.map((n) => readFile(join(folder, `p${n}`), "utf8")));
          return numbers.map((number, i) => ({ number, size: Number(sizes[i]), etag: "" }));
        } catch (error) {
          throw gone(error);
        }
      },
      async complete({ key }) {
        const path = pathOf(key);
        const folder = partsOf(key);
        try {
          await rename(join(folder, "type"), `${path}.type`).catch((error) => {
            // An earlier try got this far.
            if (!missing(error)) throw error;
          });
          await rename(join(folder, "data"), path);
        } catch (error) {
          if (!missing(error) || !(await stat(path).catch(() => null))) throw gone(error);
        }
        await rm(folder, { recursive: true, force: true });
      },
      async abort({ key }) {
        await rm(partsOf(key), { recursive: true, force: true });
      },
    },
    async put(key, body, { contentType, signal }) {
      signal?.throwIfAborted();
      const path = pathOf(key);
      // Readable by the server's user alone: other accounts on the host never see uploads.
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      // The type first: `stream` serves whatever file is at the key.
      await writeWhole(`${path}.type`, contentType, signal);
      await writeWhole(path, body, signal);
    },
    async get(key) {
      const path = pathOf(key);
      try {
        const [body, contentType] = await Promise.all([readFile(path), readFile(`${path}.type`, "utf8")]);
        return { body: new Uint8Array(body), contentType };
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async stream(key, range) {
      const file = Bun.file(pathOf(key));
      if (!(await file.exists())) return null;
      return (range ? file.slice(range.start, range.end + 1) : file).stream();
    },
    async delete(key) {
      const path = pathOf(key);
      await rm(`${path}.type`, { force: true });
      await rm(path, { force: true });
    },
    async deletePrefix(prefix) {
      const path = pathOf(prefix);
      // Recursive, so the prefix must name its folder as written: `orgs//` resolves to every workspace's folder.
      if (`${relative(base, path).split(sep).join("/")}/` !== prefix) throw new Error(`not a folder prefix: ${prefix}`);
      await rm(path, { recursive: true, force: true });
    },
    async list(prefix, limit = 1000) {
      // Walk the deepest folder the prefix names, then keep the keys that start with the whole prefix.
      const folder = prefix.slice(0, prefix.lastIndexOf("/") + 1);
      const root = folder ? pathOf(folder) : base;
      let entries: Dirent[];
      try {
        entries = await readdir(root, { recursive: true, withFileTypes: true });
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
      // Every object's file or its `.type`: a write cut short before either is still named, for a clean to take.
      const keys = new Set<string>();
      for (const entry of entries) {
        // An upload in parts still open (`partsOf`) is no object yet.
        if (!entry.isFile() || PART.test(entry.name) || basename(entry.parentPath).endsWith(".parts")) continue;
        const name = relative(root, resolve(entry.parentPath, entry.name)).split(sep).join("/");
        keys.add(`${folder}${name.endsWith(".type") ? name.slice(0, -".type".length) : name}`);
      }
      return [...keys]
        .filter((key) => key.startsWith(prefix))
        .sort()
        .slice(0, limit);
    },
    async signedUrl() {
      return null;
    },
  };
}
