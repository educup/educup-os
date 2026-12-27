import { createHmac, timingSafeEqual } from "node:crypto";

/** Pass original bytes, before JSON parsing, and lowercase HTTP headers. */
export function verifyEvent(secret: string, headers: Record<string, string>, body: Uint8Array, nowMs = Date.now()) {
  const id = headers["webhook-id"],
    ts = headers["webhook-timestamp"];
  if (
    !id ||
    !ts ||
    !/^\d{1,12}$/.test(ts) ||
    Math.abs(Math.floor(nowMs / 1000) - Number(ts)) > 300 ||
    body.length > 65536
  )
    throw new Error("stale or invalid event");
  if (!secret.startsWith("whsec_")) throw new Error("missing signing secret");
  const key = Buffer.from(secret.slice(6), "base64");
  if (key.length < 16) throw new Error("invalid signing secret");
  const expected = createHmac("sha256", key)
    .update(id + "." + ts + ".")
    .update(body)
    .digest();
  const valid = headers["webhook-signature"]?.split(" ").some((value) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(value)) return false;
    const actual = Buffer.from(value.slice(3), "base64");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
  if (!valid) throw new Error("invalid signature");
  const event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  if (event.version !== 1 || event.id !== id) throw new Error("unsupported event");
  // Check the expected org and app, then claim event.id in the same transaction as the business change.
  return event;
}
