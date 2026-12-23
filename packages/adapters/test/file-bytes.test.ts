import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createS3BlobStore, fileBehind, fileBytes, sha256Of } from "../src";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentes-bytes-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

test("a file's bytes are the file's, and stay after it is deleted", async () => {
  const path = join(dir, "a.bin");
  await Bun.write(path, "0123456789");
  const bytes = fileBytes(path);
  expect(fileBehind(bytes)).toBe(path);
  expect(fileBehind(bytes.subarray(2))).toBeUndefined();
  await rm(path);
  expect(new TextDecoder().decode(bytes)).toBe("0123456789");
});

test("many bytes are hashed in slices, the same as at once, with others let in between", async () => {
  const bytes = new Uint8Array(20 * 1024 * 1024 + 7).map((_, i) => i % 251);
  let between = 0;
  const others = setInterval(() => between++, 0);
  const hash = await sha256Of(bytes);
  clearInterval(others);
  expect(hash).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
  expect(between).toBeGreaterThan(0);
  expect(await sha256Of(new Uint8Array())).toBe(new Bun.CryptoHasher("sha256").digest("hex"));
});

test("a bucket is sent the file itself, signed for its bytes; other bytes go as they are", async () => {
  const path = join(dir, "a.bin");
  await Bun.write(path, "0123456789");
  const sent: { body: unknown; hash: string | null; type: string | null }[] = [];
  const store = createS3BlobStore(
    {
      endpoint: "https://s3.example.com",
      region: "auto",
      bucket: "files",
      accessKeyId: "key",
      secretAccessKey: "secret",
      pathStyle: true,
    },
    {
      fetch: async (_url, init) => {
        const headers = new Headers(init.headers);
        sent.push({ body: init.body, hash: headers.get("x-amz-content-sha256"), type: headers.get("content-type") });
        return new Response();
      },
    },
  );
  await store.put("k", fileBytes(path), { contentType: "video/mp4" });
  await store.put("k", new TextEncoder().encode("0123456789"), { contentType: "video/mp4" });
  const [file, plain] = sent;
  expect(file?.body).toBeInstanceOf(Blob);
  expect(await new Response(file?.body as Blob).text()).toBe("0123456789");
  expect(plain?.body).toBeInstanceOf(Uint8Array);
  expect([file?.hash, plain?.hash]).toEqual([expect.any(String), file?.hash]);
  expect(file?.type).toBe("video/mp4");
});
