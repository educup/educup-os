#!/usr/bin/env bun
import { createHash } from "node:crypto";

const [, , origin, id] = process.argv;
const token = process.env.EDUCUP_SOURCE_TOKEN;
if (
  !origin ||
  !/^(https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?|http:\/\/127\.0\.0\.1:[0-9]+)$/.test(origin) ||
  !id ||
  !/^[0-9a-f-]{36}$/i.test(id) ||
  !token ||
  !/^ecs_[a-zA-Z0-9_-]+$/.test(token)
) {
  throw new Error("Expected an HTTPS origin, a source UUID and a publisher token.");
}
const url = origin + "/api/v1/configuration-sources/" + id;
async function request<T>(path: string, body?: unknown, key?: string): Promise<T> {
  const result = await fetch(url + "/" + path, {
    method: body === undefined ? "GET" : "POST",
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(key ? { "Idempotency-Key": key } : {}),
    },
  });
  if (!result.ok) throw new Error(path + " failed with HTTP " + result.status + ". See the recovery guide.");
  return (await result.json()) as T;
}
const bytes = await Bun.file(import.meta.dir + "/skill.bundle").bytes();
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
const manifest = await Bun.file(import.meta.dir + "/manifest.json").json();
if (manifest.resources[0].digest !== digest) throw new Error("Package mismatch.");
manifest.baseRevision = (await request<{ revision: number }>("status")).revision;
const plan = await request<{
  planId: string;
  manifestDigest: string;
  baseRevision: number;
  conflicts: unknown[];
  requiredApprovals: unknown[];
  missingBlobs: string[];
}>("plan", manifest);
if (plan.conflicts.length || plan.requiredApprovals.length)
  throw new Error("Resolve conflicts or use the review workflow in the guide.");
const { planId, manifestDigest, baseRevision } = plan;
if (plan.missingBlobs.includes(digest))
  await request("uploads", { planId, digest, content: Buffer.from(bytes).toString("base64") });
console.log(await request("apply", { planId, manifestDigest, baseRevision }, planId));
