import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createS3BlobStore, fileBytes } from "@agenteschat/adapters";
import { outboundFetch } from "../src/net-guard";

/**
 * A large upload on its way to a workspace's own bucket: the file goes through the guarded client (its address checked
 * and pinned) as it is read from the disk, whole, with its length said.
 */

let dir: string;
let server: ReturnType<typeof Bun.serve>;
let got: { hash: string; length: string | null; type: string | null; signed: string | null }[];
let refuse = false;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "agentes-bucket-"));
  got = [];
  refuse = false;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: 1e9,
    async fetch(req) {
      if (refuse) return new Response("<Code>SlowDown</Code>", { status: 403 });
      const hash = new Bun.CryptoHasher("sha256");
      for await (const part of req.body as unknown as AsyncIterable<Uint8Array>) hash.update(part);
      got.push({
        hash: hash.digest("hex"),
        length: req.headers.get("content-length"),
        type: req.headers.get("content-type"),
        signed: req.headers.get("x-amz-content-sha256"),
      });
      return new Response();
    },
  });
});
afterEach(async () => {
  await server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

/** The guarded client with the bucket's address checked as ever, its socket taken to the test's own server. */
const bucket = () =>
  createS3BlobStore(
    {
      endpoint: "https://s3.example.com",
      region: "auto",
      bucket: "acme",
      accessKeyId: "key",
      secretAccessKey: "secret",
      pathStyle: true,
    },
    {
      retryMs: [],
      fetch: outboundFetch({
        resolveHost: async () => ["93.184.216.34"],
        request: ((options: object, answer: never) =>
          httpRequest(
            { ...options, protocol: "http:", hostname: "127.0.0.1", port: server.port, lookup: undefined } as never,
            answer,
          )) as unknown as typeof httpsRequest,
      }),
    },
  );

test("a file goes whole, its length and its hash said, as the same bytes held in memory do", async () => {
  const bytes = new Uint8Array(12 * 1024 * 1024);
  for (let i = 0; i < bytes.length; i += 65_536) crypto.getRandomValues(bytes.subarray(i, i + 65_536));
  const path = join(dir, "video.upload");
  await Bun.write(path, bytes);
  await bucket().put("orgs/o1/video", fileBytes(path), { contentType: "video/mp4" });
  await bucket().put("orgs/o1/video", bytes, { contentType: "video/mp4" });
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const whole = { hash, length: String(bytes.length), type: "video/mp4", signed: hash };
  expect(got).toEqual([whole, whole]);
});

test("a bucket that refuses is heard while the file is still going", async () => {
  refuse = true;
  const path = join(dir, "video.upload");
  await Bun.write(path, new Uint8Array(12 * 1024 * 1024));
  await expect(bucket().put("k", fileBytes(path), { contentType: "video/mp4" })).rejects.toThrow();
  expect(got).toEqual([]);
});
