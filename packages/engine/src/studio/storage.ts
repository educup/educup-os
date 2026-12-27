import { z } from "zod";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { type Scope, sha, uuid } from "./access";
import { applicationAssertion } from "./issuer";
import { digest as digestOf } from "./source";
import { projectRef, type SupabaseApi } from "./supabase-api";

const limit = 262144;
export const fileOperation = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("put"),
      content: z
        .string()
        .min(4)
        .max(4 * Math.ceil(limit / 3)),
    })
    .strict(),
  z.object({ action: z.literal("get"), digest: sha }).strict(),
  z.object({ action: z.literal("remove"), digest: sha }).strict(),
]);
export type FileOperation = z.infer<typeof fileOperation>;
export type FileTarget = { projectId: string; subject: string; releaseId: string };
const unavailable = () =>
  new ConflictError("Storage did not confirm the requested operation", "app_provider_unconfigured");
async function readBytes(result: Response, digest: string) {
  if (!result.body) throw unavailable();
  const reader = result.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > limit) throw unavailable();
      parts.push(item.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = Buffer.concat(parts);
  if (!bytes.length || digestOf(bytes) !== digest) throw unavailable();
  return { digest, size, content: bytes.toString("base64") };
}
/** All access is server mediated. A user can refer only to their own objects by content hash.
 * There are no signed URLs, overwrite permissions, directory listings or ambient service keys. */
export async function personalFile(api: SupabaseApi, s: Scope, target: FileTarget, input: FileOperation) {
  const op = fileOperation.parse(input);
  const subject = uuid.parse(target.subject);
  const ref = projectRef.parse(target.projectId);
  const content = op.action === "put" ? Buffer.from(op.content, "base64") : undefined;
  if (op.action === "put" && (!content || content.length > limit || content.toString("base64") !== op.content))
    throw new ValidationError("Choose a non-empty file up to 256 KiB");
  const digest = op.action === "put" ? digestOf(content ?? new Uint8Array()) : op.digest;
  const url = "https://" + ref + ".supabase.co/storage/v1/object/workspace-private/" + subject + "/" + digest;
  const send = async (method: string) => {
    const token = await applicationAssertion(api.env, s, subject, target.releaseId, undefined, {
      capability: "storage",
      file_action: method === "GET" ? "get" : op.action,
      file_digest: digest,
    });
    const headers = {
      authorization: "Bearer " + token,
      apikey: await api.publicKey(ref),
      "content-type": "application/octet-stream",
    };
    const r = await api
      .fetcher(url, {
        method,
        headers,
        body: method === "POST" ? content : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      })
      .catch(() => {
        throw unavailable();
      });
    if (method !== "GET" || !r.ok) await r.body?.cancel().catch(() => {});
    if (r.status === 401 || r.status === 403) throw new ForbiddenError();
    return r;
  };
  if (op.action === "put" && content) {
    const stored = await send("POST");
    if (!stored.ok) {
      if (![400, 409].includes(stored.status)) throw unavailable();
      // Duplicate or uncertain upload. Confirm the bytes instead of trusting an error string.
      const again = await send("GET");
      if (!again.ok) throw unavailable();
      await readBytes(again, digest);
    }
    return { digest, size: content.length };
  }
  if (op.action === "remove") {
    const removed = await send("DELETE");
    if (!removed.ok && removed.status !== 404) throw unavailable();
    return { digest, removed: true };
  }
  const download = await send("GET");
  if (!download.ok) throw unavailable();
  return readBytes(download, digest);
}
