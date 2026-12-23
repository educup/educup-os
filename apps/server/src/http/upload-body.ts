import { randomUUID } from "node:crypto";
import { type FileHandle, mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileBytes } from "@agenteschat/adapters";

/**
 * A form with a file in it (`multipart/form-data`), read as it arrives: Bun's own reader holds the whole body, then
 * the file again, so 200 MB took 500. Here a file past `SPOOL_FROM` goes to the disk as it comes and is handed on as
 * that file's bytes, mapped (`fileBytes`), and only what is on its way is held.
 */

/** A file up to this size stays in memory: most pictures and documents never touch the disk twice. */
export const SPOOL_FROM = 8 * 1024 * 1024;
/** Everything beside a file: its fields' text and each part's head. */
const HEAD_BYTES = 16 * 1024;
const MAX_PARTS = 64;
/** What a server that stopped mid-upload left behind goes once it is this old. */
const STALE_MS = 24 * 3600_000;

/** A form's file as the routes read it, wherever its bytes are. */
export interface UploadedFile {
  name: string;
  type: string;
  size: number;
  bytes: Uint8Array;
}
const uploadedFiles = new WeakSet<object>();
export const isUploadedFile = (value: unknown): value is UploadedFile =>
  typeof value === "object" && value !== null && uploadedFiles.has(value);

export class UploadTooLarge extends Error {}
/** The body isn't a form, or stops before its end. */
export class MalformedUpload extends Error {}

export interface UploadForm {
  entries: [string, string | UploadedFile][];
  /** The files it wrote go. Their bytes stay readable for whoever still holds them. */
  done: () => Promise<void>;
}

export interface UploadLimits {
  /** The folder large files wait in. */
  dir: string;
  /** The most one file may be, and all the text beside it. */
  fileBytes: number;
  textBytes: number;
  spoolFrom?: number;
}

/** Once per folder and process: what an earlier one left there. */
const swept = new Set<string>();
async function sweep(dir: string) {
  if (swept.has(dir)) return;
  swept.add(dir);
  for (const name of await readdir(dir).catch(() => [])) {
    if (!name.endsWith(".upload")) continue;
    const path = join(dir, name);
    const age = await stat(path)
      .then((s) => Date.now() - s.mtimeMs)
      .catch(() => 0);
    if (age > STALE_MS) await rm(path, { force: true }).catch(() => {});
  }
}

const boundaryOf = (contentType: string) => {
  const found = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  return found?.[1] ?? found?.[2] ?? null;
};
/** A field of `Content-Disposition`, its text as sent: browsers write quotes as %22 and never escape. */
const parameter = (head: string, name: string) => {
  const found = new RegExp(`;\\s*${name}=(?:"((?:\\\\.|[^"\\\\])*)"|([^;\\r\\n]*))`, "i").exec(head);
  return found ? (found[1] ?? found[2] ?? "") : null;
};

/** Where one part's bytes go: memory first, then a file of its own once they pass `spoolFrom`. */
class Part {
  size = 0;
  path: string | null = null;
  private held: Buffer[] = [];
  private file: FileHandle | null = null;
  constructor(
    private readonly limits: UploadLimits,
    /** The files written so far, this one's added to them; null for text, which stays in memory. */
    private readonly written: string[] | null,
    /** Told of the bytes as they come: it refuses the ones past a limit. */
    private readonly grows: (part: number, by: number) => void,
  ) {}

  async add(bytes: Buffer) {
    if (bytes.length === 0) return;
    this.size += bytes.length;
    this.grows(this.size, bytes.length);
    if (!this.file && this.written && this.size > (this.limits.spoolFrom ?? SPOOL_FROM)) {
      await mkdir(this.limits.dir, { recursive: true, mode: 0o700 });
      await sweep(this.limits.dir);
      this.path = join(this.limits.dir, `${randomUUID()}.upload`);
      this.written.push(this.path);
      // The server's user alone reads it, as any stored file.
      this.file = await open(this.path, "wx", 0o600);
      for (const kept of this.held) await writeAll(this.file, kept);
      this.held = [];
    }
    if (this.file) await writeAll(this.file, bytes);
    // A copy: what arrived may be used again for what comes next.
    else this.held.push(Buffer.from(bytes));
  }

  async close() {
    await this.file?.close();
    this.file = null;
  }

  /** What it held, once closed. */
  bytes(): Uint8Array {
    if (this.path) return fileBytes(this.path);
    const all = Buffer.concat(this.held);
    this.held = [];
    return new Uint8Array(all.buffer, all.byteOffset, all.byteLength);
  }
}

async function writeAll(file: FileHandle, bytes: Buffer) {
  for (let at = 0; at < bytes.length; ) at += (await file.write(bytes, at)).bytesWritten;
}

export async function readUpload(
  body: ReadableStream<Uint8Array> | null,
  contentType: string,
  limits: UploadLimits,
): Promise<UploadForm> {
  const boundary = boundaryOf(contentType);
  if (!body || !boundary) throw new MalformedUpload("missing boundary");
  const mark = Buffer.from(`\r\n--${boundary}`);
  const written: string[] = [];
  const entries: UploadForm["entries"] = [];
  const done = async () => {
    for (const path of written.splice(0)) await rm(path, { force: true }).catch(() => {});
  };
  const reader = body.getReader();
  // The first boundary has no line before it: as if it had.
  let rest: Buffer = Buffer.from("\r\n");
  let text = 0;
  let part: Part | null = null;
  // Text is held, so all of it counts together; what comes before the form too.
  const moreText = (_part: number, by: number) => {
    text += by;
    if (text > limits.textBytes) throw new UploadTooLarge();
  };
  const moreFile = (size: number) => {
    if (size > limits.fileBytes) throw new UploadTooLarge();
  };
  /** More of the body after `rest`; false at its end. */
  const more = async () => {
    const next = await reader.read();
    if (next.done) return false;
    const { buffer, byteOffset, byteLength } = next.value;
    const bytes = Buffer.from(buffer, byteOffset, byteLength);
    rest = rest.length > 0 ? Buffer.concat([rest, bytes]) : bytes;
    return true;
  };
  /** How many of the last bytes are the first ones of a boundary. */
  const begun = (bytes: Buffer) => {
    for (let n = Math.min(bytes.length, mark.length - 1); n > 0; n--)
      if (bytes.subarray(bytes.length - n).equals(mark.subarray(0, n))) return n;
    return 0;
  };
  /** `rest` until it holds `bytes` from its start, at most `most` of them. */
  const upTo = async (bytes: string, most: number) => {
    for (;;) {
      const at = rest.indexOf(bytes);
      if (at >= 0) return at;
      if (rest.length > most) throw new MalformedUpload("a part's head is too long");
      if (!(await more())) throw new MalformedUpload("missing final boundary");
    }
  };
  /** Everything before the next boundary, to `into`; then what follows that boundary is next. */
  const until = async (into: Part | null) => {
    for (;;) {
      const at = rest.indexOf(mark);
      // Its last bytes may be a boundary's first ones: only then do they wait for what comes next, joined to it.
      const sure = at >= 0 ? at : rest.length - begun(rest);
      const ready = rest.subarray(0, sure);
      if (into) await into.add(ready);
      else moreText(0, ready.length);
      rest = rest.subarray(at >= 0 ? at + mark.length : sure);
      if (at >= 0) return;
      if (!(await more())) throw new MalformedUpload("missing final boundary");
    }
  };
  try {
    await until(null);
    for (let n = 0; ; n++) {
      while (rest.length < 2) if (!(await more())) throw new MalformedUpload("missing final boundary");
      // `--` after the boundary: the form ends, whatever follows.
      if (rest[0] === 0x2d && rest[1] === 0x2d) break;
      if (n >= MAX_PARTS) throw new MalformedUpload("too many parts");
      const start = (await upTo("\r\n", HEAD_BYTES)) + 2;
      rest = rest.subarray(start);
      const end = await upTo("\r\n\r\n", HEAD_BYTES);
      const head = rest.subarray(0, end).toString("utf8");
      rest = rest.subarray(end + 4);
      const disposition = /^content-disposition:(.*)$/im.exec(head)?.[1] ?? "";
      const name = parameter(disposition, "name");
      const filename = parameter(disposition, "filename");
      if (name === null) throw new MalformedUpload("a part has no name");
      part = new Part(limits, filename === null ? null : written, filename === null ? moreText : moreFile);
      await until(part);
      await part.close();
      const bytes = part.bytes();
      if (filename === null) entries.push([name, new TextDecoder().decode(bytes)]);
      else {
        const type = /^content-type:\s*(.*?)\s*$/im.exec(head)?.[1] ?? "";
        const file: UploadedFile = { name: filename, type, size: part.size, bytes };
        uploadedFiles.add(file);
        entries.push([name, file]);
      }
      part = null;
    }
    return { entries, done };
  } catch (error) {
    await part?.close().catch(() => {});
    await done();
    // What is still to come is not read: the connection closes with the answer.
    await reader.cancel().catch(() => {});
    throw error;
  }
}
