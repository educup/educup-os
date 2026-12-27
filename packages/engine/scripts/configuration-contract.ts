import { z } from "zod";
import { createSourceInput, issueTokenInput, updateSourceInput } from "../src/configuration/access";
import { bindingInput } from "../src/configuration/bindings";
import { configDigest, configManifest, configPackage, configRef } from "../src/configuration/contract";
import { applyInput } from "../src/configuration/plan";
import { configurationConnectInput } from "../src/configuration/remote";
import { copyInput, disconnectInput, editCopy, reviewInput, rollbackInput } from "../src/configuration/sync";
import { uploadInput } from "../src/configuration/uploads";

const revision = z.int().nonnegative();
const refs = z.array(configRef);
const reasons = z.array(configRef.extend({ reason: z.string() }));
const plan = z.object({
  ...applyInput.shape,
  creates: refs,
  updates: refs,
  unchanged: refs,
  retirements: refs,
  conflicts: reasons,
  requiredApprovals: reasons,
  expiresAt: z.string(),
  missingBlobs: z.array(configDigest),
});
const outcome = z.object({ revision, status: z.enum(["applied", "unchanged", "rolled_back", "copied"]) });
const status = z.looseObject({
  id: z.uuid(),
  enabled: z.boolean(),
  revision,
  counts: z.record(z.string(), z.int()),
  lastSyncAt: z.string().nullable(),
  pending: z.array(z.looseObject({ id: z.uuid(), expiresAt: z.string(), approved: z.boolean() })),
});
const resource = z.looseObject({
  resourceId: z.uuid(),
  id: z.string(),
  name: z.string(),
  version: revision,
  kind: configRef.shape.kind,
  state: z.enum(["retired", "active"]),
});
const page = (type: z.ZodType) =>
  z.object({ items: z.array(type), nextCursor: z.union([z.int(), z.string(), z.null()]) });
const failure = z.object({ error: z.string(), message: z.string(), field: z.string().optional() });
const object = z.looseObject({});
const schema = (type: z.ZodType) => z.toJSONSchema(type, { io: "input", target: "draft-2020-12" });
const json = (type: z.ZodType) => ({ "application/json": { schema: schema(type) } });
export const directory = import.meta.dir + "/../../../docs/configuration-sources";
export function contracts() {
  const paths: Record<string, Record<string, unknown>> = {};
  const route = (
    method: "get" | "post" | "patch" | "put" | "delete",
    path: string,
    operationId: string,
    summary: string,
    access: "owner" | "publisher" | "either",
    input?: z.ZodType,
    output: z.ZodType = object,
    code = 200,
    query: string[] = [],
  ) => {
    const parameters: unknown[] = Array.from(path.matchAll(/\{([^}]+)\}/g), (m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string", format: "uuid" },
    }));
    for (const key of query)
      parameters.push({
        name: key,
        in: "query",
        schema: key === "limit" ? { type: "integer", minimum: 1, maximum: 100, default: 50 } : { type: "string" },
      });
    if (access !== "publisher")
      parameters.push({
        in: "header",
        name: "X-Organization-Id",
        description: "Required with an authenticated app session.",
        required: access === "owner",
        schema: { type: "string", format: "uuid" },
      });
    if (operationId === "applyPlan")
      parameters.push({
        in: "header",
        name: "Idempotency-Key",
        required: true,
        schema: { type: "string", maxLength: 200, pattern: "^[A-Za-z0-9._:-]+$" },
      });
    const security = [
      ...(access === "owner" ? [] : [{ Publisher: [] }]),
      ...(access === "publisher" ? [] : [{ OwnerSession: [] }]),
    ];
    const group = paths[path] ?? {};
    paths[path] = group;
    group[method] = {
      operationId,
      summary,
      security,
      parameters,
      ...(input ? { requestBody: { required: true, content: json(input) } } : {}),
      responses: {
        [code]: { description: "Success", content: json(output) },
        default: { description: "Check status and error code before retrying.", content: json(failure) },
      },
    };
  };
  const root = "/{id}";
  route("get", "/", "listSources", "List libraries the signed-in member manages", "owner");
  route("post", "/", "createSource", "Create a personal or team push source", "owner", createSourceInput, object, 201);
  route("get", root, "getSource", "Inspect a source or read redacted publisher status", "either", undefined, status);
  route("patch", root, "updateSource", "Update name, sharing limits or activation", "owner", updateSourceInput);
  route("get", root + "/disconnect", "disconnectPreview", "Preview affected agents and resources", "owner");
  route("delete", root, "disconnect", "Revoke, disconnect and retire managed resources", "owner", disconnectInput);
  route("get", root + "/status", "getStatus", "Read revision and pending review state", "either", undefined, status);
  route(
    "post",
    root + "/credentials",
    "issueCredential",
    "Issue or rotate a scoped credential",
    "owner",
    issueTokenInput,
    z.object({ token: z.string(), expiresAt: z.string() }),
    201,
  );
  route("delete", root + "/credentials", "revokeCredential", "Revoke the active credential", "owner");
  route(
    "post",
    root + "/plan",
    "planChanges",
    "Validate and plan a delta or snapshot",
    "publisher",
    configManifest,
    plan,
  );
  route(
    "post",
    root + "/uploads",
    "stageUpload",
    "Stage a missing canonical file bundle",
    "publisher",
    uploadInput,
    z.object({ digest: configDigest, stored: z.boolean() }),
  );
  route(
    "post",
    root + "/apply",
    "applyPlan",
    "Apply or replay a previously planned manifest",
    "publisher",
    applyInput,
    outcome,
  );
  route(
    "get",
    root + "/plans/{plan}",
    "inspectPlan",
    "Review a plan or compare one kind:id",
    "owner",
    undefined,
    object,
    200,
    ["resource"],
  );
  route("delete", root + "/plans/{plan}", "rejectPlan", "Discard a pending plan", "owner");
  route(
    "post",
    root + "/review",
    "approvePlan",
    "Approve exact content for the publisher to apply",
    "owner",
    reviewInput,
  );
  route(
    "get",
    root + "/resources",
    "listResources",
    "Page through the catalog",
    "either",
    undefined,
    page(resource),
    200,
    ["limit", "cursor", "kind", "state", "q"],
  );
  route(
    "get",
    root + "/resources/{resource}",
    "getResource",
    "Inspect one resource using its internal ID",
    "either",
    undefined,
    resource,
  );
  route(
    "get",
    root + "/history",
    "history",
    "Page through retained revision summaries",
    "either",
    undefined,
    page(object),
    200,
    ["limit", "cursor"],
  );
  route("post", root + "/rollback", "rollback", "Restore content as a fresh revision", "owner", rollbackInput, outcome);
  route("post", root + "/copy", "detachResource", "Make an independent copy", "owner", copyInput, object, 201);
  route("put", root + "/copy", "editCopy", "Edit an independent copy", "owner", editCopy);
  route(
    "post",
    root + "/connect",
    "connectServer",
    "Start an approved account connection",
    "owner",
    configurationConnectInput,
  );
  route("get", root + "/agents", "eligibleAgents", "List agents manageable for this source", "owner");
  route("get", root + "/agents/{agentId}", "getBinding", "Read grants and availability", "owner");
  route(
    "put",
    root + "/agents/{agentId}",
    "setBinding",
    "Replace inheritance and explicit overrides",
    "owner",
    bindingInput,
  );
  route(
    "post",
    root + "/agents/{agentId}/discover/{resourceId}",
    "discoverTools",
    "Start the selected local server for review",
    "owner",
  );
  return {
    "manifest.schema.json": schema(configManifest),
    "bundle.schema.json": schema(configPackage),
    "openapi.json": {
      openapi: "3.1.0",
      info: { title: "EducUp OS configuration sources", version: "1.0.0" },
      servers: [{ url: "/api/v1/configuration-sources" }],
      paths,
      components: {
        securitySchemes: {
          Publisher: { type: "http", scheme: "bearer", bearerFormat: "ecs_" },
          OwnerSession: {
            type: "apiKey",
            in: "cookie",
            name: "better-auth.session_token",
            description:
              "App session issued by this server. Use its configured cookie name and same-origin protections.",
          },
        },
      },
    },
  };
}
if (import.meta.main)
  for (const [name, document] of Object.entries(contracts()))
    await Bun.write(directory + "/" + name, JSON.stringify(document, null, 2) + "\n");
