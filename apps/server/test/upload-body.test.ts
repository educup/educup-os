import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isUploadedFile,
  MalformedUpload,
  readUpload,
  type UploadedFile,
  UploadTooLarge,
} from "../src/http/upload-body";

let dir: string;
beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), "agentes-upload-")), "waiting");
});
afterEach(() => rm(join(dir, ".."), { recursive: true, force: true }));
const waiting = () => readdir(dir).catch(() => []);

const limits = () => ({ dir, fileBytes: 300_000, textBytes: 1_000, spoolFrom: 100_000 });
/** `bytes` as a body that comes `step` bytes at a time. */
const inPieces = (bytes: Uint8Array, step: number) => {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + step));
      at += step;
    },
  });
};
async function formOf(form: FormData) {
  const res = new Response(form);
  return { type: res.headers.get("content-type") ?? "", bytes: new Uint8Array(await res.arrayBuffer()) };
}
const noise = (n: number) => {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i += 65_536) crypto.getRandomValues(bytes.subarray(i, Math.min(n, i + 65_536)));
  return bytes;
};

describe("a form read as it arrives", () => {
  test("says what Bun's own reader says, however the body is cut", async () => {
    const form = new FormData();
    form.set("title", "Relatório\r\nde maio 中");
    // Bytes that look like a boundary's start, at every place a cut may fall.
    const tricky = new Uint8Array(Buffer.from(`--\r\n--\r\r\n-\r\n--${"-".repeat(40)}\r\n`.repeat(20)));
    form.set("file", new File([tricky], 'ação "final"; v2.txt', { type: "text/plain" }));
    form.append("file", new File([], "vazio.bin"));
    form.set("empty", "");
    const { type, bytes } = await formOf(form);
    const theirs = await new Response(bytes, { headers: { "content-type": type } }).formData();
    for (const step of [1, 2, 3, 7, 61, 1000, bytes.length]) {
      const { entries, done } = await readUpload(inPieces(bytes, step), type, limits());
      const expected = [...theirs.entries()];
      expect(entries.map(([k]) => k)).toEqual(expected.map(([k]) => k));
      for (const [i, [, value]] of entries.entries()) {
        const other = expected[i]?.[1] as unknown;
        if (typeof value === "string") expect(value).toBe(other as string);
        else {
          expect(isUploadedFile(value)).toBe(true);
          const file = other as File;
          expect([value.name, value.type, value.size]).toEqual([file.name, file.type, file.size]);
          expect(value.bytes).toEqual(new Uint8Array(await file.arrayBuffer()));
        }
      }
      await done();
    }
    expect(await waiting()).toEqual([]);
  });

  test("a large file waits on the disk, readable by the server alone, and is gone once it is done with", async () => {
    const large = noise(250_000);
    const form = new FormData();
    form.set("file", new File([large], "video.mp4", { type: "video/mp4" }));
    form.set("note", "after it");
    const { type, bytes } = await formOf(form);
    const { entries, done } = await readUpload(inPieces(bytes, 40_000), type, limits());
    const file = entries[0]?.[1] as UploadedFile;
    expect(await waiting()).toHaveLength(1);
    expect(file.size).toBe(large.length);
    expect(Buffer.compare(file.bytes, large)).toBe(0);
    expect(entries[1]).toEqual(["note", "after it"]);
    await done();
    expect(await waiting()).toEqual([]);
    // Whoever still holds its bytes goes on reading them.
    expect(Buffer.compare(file.bytes, large)).toBe(0);
  });

  test("past a limit, cut short or no form at all: refused, and nothing stays on the disk", async () => {
    const send = async (form: FormData, cut = 0) => {
      const { type, bytes } = await formOf(form);
      return readUpload(inPieces(bytes.subarray(0, bytes.length - cut), 30_000), type, limits());
    };
    const file = (n: number) => {
      const form = new FormData();
      form.set("file", new File([noise(n)], "f.bin"));
      return form;
    };
    await expect(send(file(300_001))).rejects.toBeInstanceOf(UploadTooLarge);
    await expect(send(file(200_000), 100)).rejects.toBeInstanceOf(MalformedUpload);
    const words = new FormData();
    words.set("a", "x".repeat(600));
    words.set("b", "x".repeat(600));
    await expect(send(words)).rejects.toBeInstanceOf(UploadTooLarge);
    const text = new TextEncoder().encode("only words");
    await expect(readUpload(inPieces(text, 4), "multipart/form-data; boundary=x", limits())).rejects.toBeInstanceOf(
      MalformedUpload,
    );
    await expect(readUpload(inPieces(text, 4), "multipart/form-data", limits())).rejects.toBeInstanceOf(
      MalformedUpload,
    );
    await expect(readUpload(null, "multipart/form-data; boundary=x", limits())).rejects.toBeInstanceOf(MalformedUpload);
    // The person left halfway.
    const { type, bytes } = await formOf(file(200_000));
    let sent = false;
    const left = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return controller.error(new Error("connection closed"));
        sent = true;
        controller.enqueue(bytes.slice(0, 150_000));
      },
    });
    await expect(readUpload(left, type, limits())).rejects.toThrow("connection closed");
    expect(await waiting()).toEqual([]);
  });

  test("what a server that stopped halfway left there goes with a later upload, a day on", async () => {
    await Bun.write(join(dir, "old.upload"), "x");
    await Bun.write(join(dir, "now.upload"), "x");
    await Bun.write(join(dir, "other.txt"), "x");
    const before = new Date(Date.now() - 25 * 3600_000);
    await utimes(join(dir, "old.upload"), before, before);
    await utimes(join(dir, "other.txt"), before, before);
    const form = new FormData();
    form.set("file", new File([noise(150_000)], "f.bin"));
    const { type, bytes } = await formOf(form);
    await (await readUpload(inPieces(bytes, 50_000), type, limits())).done();
    expect((await waiting()).sort()).toEqual(["now.upload", "other.txt"]);
  });
});
