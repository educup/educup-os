import type { BlobStore } from "@agenteschat/adapters";
import { TRACKER_LIMITS } from "@agenteschat/analytics";
import { AGENT_IMAGE, APP_FILES_PATH, FEEDBACK_INBOX_BYTES } from "@agenteschat/engine";
import { SKILL_ZIP_BASE64_CHARS } from "@agenteschat/tokens/skills";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { FILE_PART_PATH, MULTIPART_PATHS } from "../routes/app/context";
import { apiError } from "./errors";
import { SPOOL_FROM } from "./upload-body";

const KIB = 1024;
const MIB = 1024 * KIB;

/**
 * The most an `/api/*` request may send unless its path says otherwise below. Above the largest thing the apps send
 * as plain JSON (a table of `ARTIFACT_LIMITS.tableBytes`), so no route has to ask for it.
 */
export const API_BODY_BYTES = 8 * MIB;

/**
 * Routes that cap their own body: the uploads and imports with their own answer when it is too large, the webhooks
 * and a computer's upload, which count the bytes as they read them, an AI app's file, and the git proxy, which passes
 * a push through without holding it.
 */
const OWN_LIMIT = [
  ...MULTIPART_PATHS,
  FILE_PART_PATH,
  /\/organizations\/[^/]+\/imports$/,
  /\/organizations\/[^/]+\/vault\/import$/,
  /^\/api\/machines\/uploads\//,
  /^\/api\/webhooks\//,
  /^\/api\/hooks\//,
  /^\/api\/github-app\/webhook$/,
  /^\/api\/git\//,
  new RegExp(`^${APP_FILES_PATH}$`),
];

/** A skill's folder as a base64 zip: what the import's own schema accepts, and the fields around it. */
const SKILL_ZIP_BYTES = SKILL_ZIP_BASE64_CHARS + MIB;

/**
 * Paths with a limit of their own, first match wins, and before the routes that cap themselves: nothing under
 * `/api/auth/` is left without a limit by how its path ends. A new route with a large JSON body gets a line here.
 */
const LIMITS: [RegExp, number][] = [
  [/^\/api\/support\/intercom\//, 2 * MIB],
  [/^\/api\/v1\/configuration-sources\/[^/]+\/uploads$/, 12 * MIB],
  // Signing in and up: read before anyone is known, and never more than a few fields.
  [/^\/api\/auth\//, 256 * KIB],
  [/\/organizations\/[^/]+\/skills\/import$/, SKILL_ZIP_BYTES],
  // A batch of notes: the web app keeps one under 8 Mi characters of JSON, and a character is up to 3 bytes on the wire.
  [/\/organizations\/[^/]+\/wiki\/import$/, 32 * MIB],
  // An agent's own image (ADR 0282): 2 MB of picture as base64, its content type and the JSON around them.
  [/\/organizations\/[^/]+\/agents\/[^/]+\/image$/, AGENT_IMAGE.base64Chars + 16 * KIB],
  // Another server's feedback with its pictures as base64 (ADR 0160 §13).
  [/^\/api\/feedback\/inbox$/, FEEDBACK_INBOX_BYTES],
  // Product analytics' tracker calls (ADR 0274): a view or an event, read before anyone is known.
  [/^\/api\/app\/t\//, TRACKER_LIMITS.bodyBytes],
];

/** The most a request to `path` may send, or null where the route caps it itself. */
export function apiBodyMax(path: string): number | null {
  const own = LIMITS.find(([p]) => p.test(path))?.[1];
  if (own !== undefined) return own;
  return OWN_LIMIT.some((p) => p.test(path)) ? null : API_BODY_BYTES;
}

const tooLarge = (c: Context) => apiError(c, 413, "too_large", "The request is too large");
const limiters = new Map<number, ReturnType<typeof bodyLimit>>();
const limiter = (maxSize: number) => {
  const made = limiters.get(maxSize) ?? bodyLimit({ maxSize, onError: tooLarge });
  limiters.set(maxSize, made);
  return made;
};

/**
 * Upload bodies this process holds at once, by what each one holds of its `Content-Length`: most routes read their body
 * whole (a form, its bytes, a copy for storage), so ten files of 50 MB at once held over a gigabyte. Past it a new
 * upload waits up to `UPLOAD_WAIT_MS` for room, then gets `503 server_busy` with a `Retry-After`; an upload alone may
 * be larger.
 */
export const UPLOAD_BUDGET_BYTES = 128 * MIB;
export const UPLOAD_WAIT_MS = 30_000;

/** A file's form is read as it arrives, all but its start kept on the disk (`readUpload`). */
const SPOOLED = /\/organizations\/[^/]+\/artifacts(\/[^/]+)?\/files$/;
/** Seconds an upload's connection may stay silent: while its file is stored nothing is said, however slow the bucket. */
export const UPLOAD_IDLE_S = 255;
export const isFileUpload = (req: Pick<Request, "method" | "url">) =>
  req.method === "POST" && SPOOLED.test(new URL(req.url).pathname);
/**
 * The most such an upload holds: its file until it goes to the disk, and the form's text. So twelve large files come in
 * at once, whatever their size, and at most twelve wait on the disk (3 GB).
 */
export const SPOOLED_UPLOAD_BYTES = SPOOL_FROM + 2 * MIB;

/**
 * Uploads take what they hold from `budget` while their route runs; `withUploadRoom` holds the process's one.
 * `own`: a route outside `/api/*`, with the bytes it holds and its own answer when there is no room.
 * `spools`:
 * a file goes from the disk to where it is kept without being held.
 */
export function uploadRoom(budget = UPLOAD_BUDGET_BYTES, waitMs = UPLOAD_WAIT_MS, spools = false) {
  let held = 0;
  const waiting = new Set<() => void>();
  return async (
    c: Context,
    next: () => Promise<void>,
    own?: { bytes: number; full: () => Response },
    spool = spools,
  ): Promise<void> => {
    const whole = own?.bytes ?? Number(c.req.header("content-length") ?? 0);
    if (!(whole > 0) || !(own || UPLOADS.some((p) => p.test(c.req.path)))) return next();
    const size = spool && SPOOLED.test(c.req.path) ? Math.min(whole, SPOOLED_UPLOAD_BYTES) : whole;
    const deadline = Date.now() + waitMs;
    while (held > 0 && held + size > budget) {
      const left = deadline - Date.now();
      if (left <= 0) {
        c.header("retry-after", "10");
        // Set, not returned: it runs as another middleware's `next`, whose answer is the context's.
        c.res = own?.full() ?? apiError(c, 503, "server_busy", "Too many uploads at once here: try again in a moment");
        return;
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        waiting.add(done);
      });
    }
    held += size;
    try {
      await next();
    } finally {
      held -= size;
      for (const wake of [...waiting]) wake();
    }
  };
}
export const withUploadRoom = uploadRoom();

/** The bodies an upload's room counts: files, their parts, imports and another server's feedback. */
const UPLOADS = [
  ...MULTIPART_PATHS,
  FILE_PART_PATH,
  /\/organizations\/[^/]+\/imports$/,
  /\/organizations\/[^/]+\/vault\/import$/,
  /\/organizations\/[^/]+\/skills\/import$/,
  /\/organizations\/[^/]+\/wiki\/import$/,
  /^\/api\/feedback\/inbox$/,
];

/**
 * Refuses a body past its path's limit before any route reads it: without it a request nobody signed could make the
 * server hold as much as the HTTP server accepts. Uploads then wait for room (`uploadRoom`).
 *
 * `blobs`: where the server keeps its files. Postgres takes each one whole, and Windows can't map one from the disk:
 * there a file's upload counts whole, as any other.
 */
export function apiBodyLimit(blobs?: Pick<BlobStore, "kind">) {
  const spools = blobs !== undefined && blobs.kind !== "postgres" && process.platform !== "win32";
  const room = withUploadRoom;
  return createMiddleware((c, next) => {
    // A read sends none: nothing to look up for its path.
    if ((c.req.method === "GET" || c.req.method === "HEAD") && !c.req.raw.body) return next();
    const max = apiBodyMax(c.req.path);
    const route = () => room(c, next, undefined, spools);
    return max === null ? route() : limiter(max)(c, route);
  });
}
