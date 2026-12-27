/** Generate portable v1 project and HTTP schemas from the validators used in production. */
import { join } from "node:path";
import { z } from "zod";
import { sha, uuid } from "../src/studio/access";
import { projectManifest } from "../src/studio/manifest";
import { resourceRequest } from "../src/studio/resources";
import { bridgeRequest, serving } from "../src/studio/runtime";

const json = (s: z.ZodType) => z.toJSONSchema(s, { io: "input", target: "draft-2020-12" });
const fields = z.record(z.string(), z.unknown());
const empty = z.object({}).strict();
const scope = { orgId: uuid, appId: uuid };
const session = z.object({
  ...scope,
  token: z.string().regex(/^sls_[\w-]+$/),
  releaseId: uuid,
  expiresAt: z.iso.datetime(),
});
const context = z.object({
  ...scope,
  name: z.string(),
  releaseId: uuid,
  version: sha,
  environment: z.literal("production"),
  permissions: z.array(z.string()),
  identity: fields.nullable(),
  teams: z.array(fields),
  operations: z.array(fields),
  functions: z.array(z.string()),
  connections: z.array(z.string()),
});
const result = z.object({
  status: z.enum(["done", "approval", "rejected", "expired"]),
  operation: z.string().optional(),
  receiptId: uuid.optional(),
  result: fields.optional(),
});
const event = z.object({
  version: z.literal(1),
  id: uuid,
  type: z.enum(["operation.committed", "release.activated", "schedule.elapsed"]),
  ...scope,
  releaseId: uuid.nullable(),
  createdAt: z.iso.datetime(),
  data: fields,
});
const content = (s: z.ZodType) => ({ "application/json": { schema: json(s) } });
const pathParams = ["orgId", "appId"].map((name) => ({
  in: "path",
  name,
  required: true,
  schema: { type: "string", format: "uuid" },
}));
const header = (name: string) => ({ in: "header", name, required: true, schema: { type: "string" } });
const errors = {
  400: { description: "Malformed request" },
  403: { description: "Denied, expired or origin mismatch" },
  404: { description: "App, version, action or resource unavailable" },
  409: { description: "Stale revision, changed release or idempotency conflict" },
  413: { description: "Body too large" },
  422: { description: "Validation error" },
  429: { description: "Slow down before retrying" },
  default: { description: "Request failed. Obtain fresh state before retrying a change." },
};
const path = "/api/apps/run/{orgId}/{appId}/";
const directory = "/api/apps/identity/{orgId}/{appId}/production/.well-known/";
const runtime = (name: string, summary: string, input: z.ZodType, output: z.ZodType) => ({
  post: {
    summary,
    operationId: name,
    parameters: [...pathParams, header("Origin")],
    security: name === "exchange" || name === "serving" ? [] : [{ AppSession: [] }],
    requestBody: { required: true, content: content(input) },
    responses: {
      200: {
        description: "Result for the authorized app and environment",
        content: content(z.object({ result: output })),
      },
      ...errors,
    },
  },
});
const metadata = (summary: string) => ({
  get: {
    summary,
    parameters: pathParams,
    responses: { 200: { description: "Production issuer metadata", content: content(fields) }, 404: errors[404] },
  },
});
const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Workspace Apps runtime",
    version: "1.0.0",
    description:
      "Companion endpoints for a standalone origin. No workspace cookie. The origin must match the verified app domain. MCP uses Streamable HTTP at its own resource URLs.",
  },
  components: {
    securitySchemes: { AppSession: { type: "http", scheme: "bearer", bearerFormat: "Opaque app session" } },
  },
  paths: {
    [directory + "openid-configuration"]: metadata("Find the production issuer and its public keys"),
    [directory + "jwks.json"]: metadata("Get active and rotating public verification keys"),
    [path + "exchange"]: runtime(
      "exchange",
      "Redeem a single-use launch code issued for this origin",
      z.object({ code: z.string() }).strict(),
      session,
    ),
    [path + "serving"]: runtime(
      "serving",
      "Check the release digest and asset path. Private paths also need a session.",
      serving,
      z.object({ allowed: z.literal(true) }),
    ),
    [path + "context"]: runtime(
      "context",
      "Read authorized identity, permissions, teams, functions and tool schemas",
      empty,
      context,
    ),
    [path + "call"]: runtime(
      "call",
      "Run a read or request an approval-bound write. Use a stable requestKey for writes.",
      bridgeRequest,
      result,
    ),
    [path + "resource"]: runtime(
      "resource",
      "Read watched changes, use private files, or call a reviewed transform",
      resourceRequest,
      fields,
    ),
    [path + "close"]: runtime("close", "End this session", empty, z.object({ closed: z.literal(true) })),
  },
  webhooks: {
    appEvent: {
      post: {
        summary: "Receive a signed event on the configured HTTPS callback",
        parameters: ["webhook-id", "webhook-timestamp", "webhook-signature"].map(header),
        requestBody: { required: true, content: content(event) },
        responses: {
          "2XX": { description: "Durably accepted or already processed" },
          default: { description: "Retry network errors, 408, 429 and server errors up to the delivery limit" },
        },
      },
    },
  },
};
export function contracts() {
  const manifest = json(projectManifest);
  return {
    "manifest.schema.json": {
      ...manifest,
      title: "Workspace app.yaml v1",
      description:
        "Relative POSIX paths. In addition to this shape, the server validates safe paths, operation permissions, schedule offsets, schema references and release compatibility.",
    },
    "openapi.json": openapi,
  };
}
if (import.meta.main) {
  for (const [file, value] of Object.entries(contracts())) {
    const target = join(import.meta.dir, "../../../docs/workspace-apps", file);
    await Bun.write(target, JSON.stringify(value, null, 2) + "\n");
  }
}
