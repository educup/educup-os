import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import type { Context } from "hono";
import { accepts, COMPRESS_MIN_BYTES } from "./compress";

/**
 * What the web's own files cost a person on their way: its page, asked for at every opening, and the files whose names
 * don't change with what they hold (icons, brands, the manifest).
 */

type Coding = "br" | "gzip";
/** Each page as sent, with its compressed copies: the app's own, and one per kind of host it is marked for. */
const pages = new Map<string, Partial<Record<Coding, Uint8Array>>>();
/** More pages than a build has, marked for a host or not. */
const PAGES_KEPT = 32;

function packed(page: string, coding: Coding): Uint8Array {
  const copies = pages.get(page) ?? {};
  if (!pages.has(page)) {
    if (pages.size >= PAGES_KEPT) pages.clear();
    pages.set(page, copies);
  }
  const kept = copies[coding];
  if (kept) return kept;
  const bytes = Buffer.from(page);
  const made =
    coding === "br"
      ? brotliCompressSync(bytes, {
          params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength },
        })
      : gzipSync(bytes, { level: 9 });
  copies[coding] = made;
  return made;
}

/**
 * The page, compressed. Whole it is a little over what a server sends before it waits for a first acknowledgement (ten
 * packets, some 14 KB): its end, and with it every file it names, came a round trip later. Made once per page and kept:
 * it is the same text for everyone, with nothing of the person in it.
 */
export async function sendPageCompressed(c: Context) {
  const res = c.res;
  if (c.req.method !== "GET" || !res.body || res.headers.has("content-encoding")) return;
  const answer = pageResponse(await res.text(), c.req.header("accept-encoding"), res);
  // Unset first: Hono's setter would copy the old answer's headers (its length among them) over these.
  c.res = undefined;
  c.res = answer;
}

/** `page` as this browser takes it, with the status and headers of `init`. */
export function pageResponse(
  page: string,
  accepted: string | undefined,
  init: { status: number; statusText?: string; headers: Headers | Record<string, string> },
): Response {
  const headers = new Headers(init.headers);
  headers.append("vary", "Accept-Encoding");
  const coding = accepts(accepted, "br") ? "br" : accepts(accepted, "gzip") ? "gzip" : null;
  let body: string | Uint8Array<ArrayBuffer> = page;
  headers.delete("content-length");
  if (coding && page.length >= COMPRESS_MIN_BYTES) {
    body = new Uint8Array(packed(page, coding));
    headers.set("content-encoding", coding);
    headers.set("content-length", String(body.byteLength));
  }
  return new Response(body, { status: init.status, statusText: init.statusText ?? "", headers });
}

/**
 * A picture, font or manifest whose name stays while what it holds may change: kept for a day, and then shown while the
 * browser asks whether it changed (`ETag`). With no word on how long it lasts, browsers asked for each icon again at
 * every opening. Any other file (the service worker, a download) is asked about each time, and sent only if it changed.
 */
export const NAMED_FILE_CACHE = "public, max-age=86400, stale-while-revalidate=604800";
const LOOKS = /\.(svg|png|jpe?g|webp|avif|gif|ico|woff2?|webmanifest)$/;

export async function sendNamedFile(c: Context) {
  const res = c.res;
  if (c.req.method !== "GET" || res.status !== 200 || !res.body) return;
  const bytes = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  const etag = `W/"${Bun.hash(bytes).toString(36)}"`;
  headers.set("cache-control", LOOKS.test(c.req.path) ? NAMED_FILE_CACHE : "no-cache");
  headers.set("etag", etag);
  const known = c.req
    .header("if-none-match")
    ?.split(",")
    .some((tag) => tag.trim() === etag);
  if (known) headers.delete("content-length");
  c.res = undefined;
  c.res = known ? new Response(null, { status: 304, headers }) : new Response(bytes, { status: 200, headers });
}
