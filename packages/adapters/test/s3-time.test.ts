import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import { createS3BlobStore, StorageError } from "../src";

/**
 * How long a bucket has: a fixed time to answer, and as much more as the bytes deserve at the slowest pace taken. Told
 * here in tenths of a second: 200 ms to answer, 1 MB a second.
 */

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => server?.stop(true));

const storeAt = (port: number) =>
  createS3BlobStore(
    {
      endpoint: `http://127.0.0.1:${port}`,
      region: "auto",
      bucket: "files",
      accessKeyId: "key",
      secretAccessKey: "secret",
      pathStyle: true,
    },
    { timeoutMs: 200, bytesPerSecond: 1_000_000, retryMs: [0, 0] },
  );

type Answer = (req: Request) => Promise<Response>;
function bucket(answer: Answer) {
  let tries = 0;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      tries++;
      return answer(req);
    },
  });
  return { store: storeAt(server.port as number), tries: () => tries };
}
const taking =
  (ms: number): Answer =>
  async (req) => {
    await req.arrayBuffer();
    await Bun.sleep(ms);
    return new Response();
  };
const why = (work: Promise<unknown>) =>
  work.then(
    () => "done",
    (error: unknown) => (error instanceof StorageError ? error.code : error),
  );
const bytes = (n: number) => new Uint8Array(n);

test("a large object has the time its size deserves; a small one what it always had", async () => {
  // 500 KB: 200 ms and 500 more.
  const large = bucket(taking(450));
  expect(await why(large.store.put("k", bytes(500_000), { contentType: "video/mp4" }))).toBe("done");
  expect(large.tries()).toBe(1);
  server?.stop(true);
  const small = bucket(taking(450));
  expect(await why(small.store.put("k", bytes(100), { contentType: "text/plain" }))).toBe("network");
  expect(small.tries()).toBe(3);
});

test("one that never answers is given up on, and a large body is not sent again to the same end", async () => {
  const stuck = bucket(() => new Promise(() => {}));
  const from = performance.now();
  expect(await why(stuck.store.put("k", bytes(500_000), { contentType: "video/mp4" }))).toBe("network");
  expect(performance.now() - from).toBeLessThan(1_500);
  expect(stuck.tries()).toBe(1);
  expect(await why(stuck.store.delete("k"))).toBe("network");
  expect(await why(stuck.store.list("orgs/"))).toBe("network");
  // A stream has to be answered in time too, however long it may then be read for.
  expect(await why(stuck.store.stream?.("k") ?? Promise.resolve())).toBe("network");
});

test("a large body the bucket turns away for a moment is sent again", async () => {
  let first = true;
  const busy = bucket(async (req) => {
    await req.arrayBuffer();
    if (!first) return new Response();
    first = false;
    return new Response("", { status: 503 });
  });
  expect(await why(busy.store.put("k", bytes(500_000), { contentType: "video/mp4" }))).toBe("done");
  expect(busy.tries()).toBe(2);
});

/** An object of `size` bytes, its length said: half of it at once, and the rest after `ms`. */
async function giving(size: number, ms: number) {
  const node = createServer((_req, res) => {
    res.writeHead(200, { "content-length": size });
    res.write(bytes(size / 2));
    setTimeout(() => res.end(bytes(size / 2)), ms);
  });
  await new Promise<void>((up) => node.listen(0, "127.0.0.1", up));
  const { port } = node.address() as { port: number };
  return { store: storeAt(port), close: () => node.closeAllConnections() };
}

test("reading has the same: by its size once answered, and never without an end", async () => {
  const large = await giving(500_000, 450);
  expect((await large.store.get("k"))?.body.length).toBe(500_000);
  const stalled = await giving(1_000, 1_500);
  expect(await why(stalled.store.get("k"))).toBe("network");
  // Streamed, it goes at its receiver's pace.
  const streamed = await giving(1_000, 450);
  const stream = await streamed.store.stream?.("k");
  expect((await new Response(stream).arrayBuffer()).byteLength).toBe(1_000);
  for (const one of [large, stalled, streamed]) one.close();
});
