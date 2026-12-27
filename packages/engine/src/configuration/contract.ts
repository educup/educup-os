import { createHash } from "node:crypto";
import { z } from "zod";
import { isPublicHostName } from "../net-guard";
import { parseSkillMarkdown } from "../skills";

/** Publisher v1. This is not a client session or a connector grant. The authenticated source is
 * the only authority for ownership, scope and capabilities. Keep the schema closed at every level. */
export const configKinds = ["skill", "instructions", "mcp-server"] as const;
export const configPlatforms = ["linux", "macos", "windows"] as const;
export const configScopes = ["read", "plan", "sync", "skills:sync", "instructions:sync", "mcp:sync"] as const;
export const configLimits = {
  manifest: 1_000_000,
  blob: 8_388_608,
  total: 32 * 1024 * 1024,
  file: 2_000_000,
  files: 256,
  resources: 500,
  ttl: 30 * 60 * 1000,
};
export type ConfigKind = (typeof configKinds)[number];
export type ConfigScope = (typeof configScopes)[number];
export class ConfigError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 503 = 422,
    readonly field?: string,
  ) {
    super(message);
  }
}
export function configCheck(value: unknown, message: string, field?: string): asserts value {
  if (!value) throw new ConfigError("invalid_manifest", message, 422, field);
}
export const configId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const configDigest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const platform = z.enum(configPlatforms);
const list = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .min(1)
    .max(64)
    .refine((xs) => new Set(xs).size === xs.length);
const deps = z.strictObject({
  platforms: list(platform).optional(),
  cli: list(configId).optional(),
  mcp: list(configId).optional(),
  tools: list(configId).optional(),
});
export const configRequirements = deps.extend({
  anyOf: z
    .array(deps.refine((x) => Object.keys(x).length > 0))
    .min(1)
    .max(16)
    .optional(),
});
export type ConfigRequirements = z.infer<typeof configRequirements>;
const execution = z.enum(["local", "remote", "any"]);
const envName = z.string().regex(/^[A-Z_][A-Z0-9_]{0,127}$/);
const envRef = z.strictObject({ source: z.literal("local-environment"), name: envName });
const oauth = z.strictObject({ type: z.literal("oauth") });
const fromVault = z.strictObject({
  type: z.enum(["bearer", "api-key"]),
  reference: configId,
  header: z
    .string()
    .regex(/^X-[A-Za-z0-9-]{1,80}$/i)
    .optional(),
});
const httpEndpoint = z.strictObject({
  transport: z.literal("streamable-http"),
  url: z
    .string()
    .max(2048)
    .regex(/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._/-]*)?$/),
  authentication: z.union([oauth, fromVault, z.strictObject({ type: z.literal("none") })]),
});
const stdioEndpoint = z.strictObject({
  transport: z.literal("stdio"),
  command: configId,
  args: z
    .array(z.string().regex(/^-*[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}$/))
    .max(64)
    .optional(),
  platforms: list(platform),
  environment: z.record(envName, envRef).optional(),
});
export const configEndpoint = z.discriminatedUnion("transport", [httpEndpoint, stdioEndpoint]);
export type ConfigEndpoint = z.infer<typeof configEndpoint>;
const resourceBase = { id: configId, name: z.string().trim().min(1).max(128).optional() };
const bundle = {
  ...resourceBase,
  digest: configDigest,
  execution: execution.optional(),
  requires: configRequirements.optional(),
};
const mcp = { ...resourceBase, kind: z.literal("mcp-server") };
const entry = z.union([
  z.strictObject({ ...bundle, kind: z.literal("skill") }),
  z.strictObject({ ...bundle, kind: z.literal("instructions") }),
  z.strictObject({ ...mcp, ...httpEndpoint.shape }),
  z.strictObject({ ...mcp, ...stdioEndpoint.shape }),
  z.strictObject({
    ...mcp,
    endpoints: z
      .array(z.strictObject({ name: configId, endpoint: configEndpoint }))
      .min(1)
      .max(16),
  }),
]);
export const configRef = z.strictObject({ kind: z.enum(configKinds), id: configId });
export type ResourceRef = z.infer<typeof configRef>;
export type SourceResource = z.infer<typeof entry>;
export const configManifest = z.strictObject({
  schemaVersion: z.literal("1.0"),
  revision: configId,
  baseRevision: z.number().int().nonnegative(),
  mode: z.enum(["snapshot", "delta"]),
  resources: z.array(entry).max(configLimits.resources),
  removals: z.array(configRef).max(configLimits.resources).optional(),
});
export type ConfigManifest = z.infer<typeof configManifest>;
export const resourceKey = (r: ResourceRef) => r.kind + ":" + r.id;
export const refOf = ({ kind, id }: ResourceRef): ResourceRef => ({ kind, id });
export const scopeFor = (kind: ConfigKind): ConfigScope =>
  kind === "skill" ? "skills:sync" : kind === "instructions" ? "instructions:sync" : "mcp:sync";
export const hashBytes = (bytes: Uint8Array | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
/** A manifest is compared by structural content. File bundles instead use the exact uploaded bytes. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ":" + canonical(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
export const semanticHash = (x: unknown) => hashBytes(canonical(x));
const inlineSecret =
  /-----BEGIN [\w ]*PRIVATE KEY-----|ecs_[\w-]{32,}|gh[pousr]_[\w]{30,}|github_pat_[\w]{30,}|AKIA[A-Z0-9]{16}|sk-[\w-]{24,}|Bearer\s+[\w.-]{20,}|(?:token|password|secret|api[_-]?key)["']?\s*[:=]\s*["']?[\w.+/-]{12,}/i;
function checkText(text: string) {
  configCheck(
    !text.includes("\u0000") && !inlineSecret.test(text),
    "Remove credentials and invalid characters from the package.",
  );
}
export function alternatives(
  resource: Extract<SourceResource, { kind: "mcp-server" }>,
): { name: string; endpoint: ConfigEndpoint }[] {
  return "endpoints" in resource ? resource.endpoints : [{ name: "default", endpoint: resource }];
}
function validateEndpoint(endpoint: ConfigEndpoint) {
  if (endpoint.transport === "streamable-http") {
    let host: string;
    try {
      host = new URL(endpoint.url).hostname;
    } catch {
      throw new ConfigError("invalid_endpoint", "Use a public HTTPS endpoint.");
    }
    configCheck(isPublicHostName(host), "Use a public HTTPS endpoint.");
    if (endpoint.authentication.type === "api-key")
      configCheck(endpoint.authentication.header, "Supply a header for the Vault reference.");
  } else {
    configCheck(
      !endpoint.args?.some((a) => /token|password|secret|api.key/i.test(a)),
      "Use environment references for credentials.",
    );
    configCheck(Object.keys(endpoint.environment ?? {}).length <= 64, "Too many environment references.");
  }
}
export function parseManifest(input: unknown): ConfigManifest {
  const out = configManifest.safeParse(input);
  if (!out.success) {
    const path = out.error.issues[0]?.path.map(String).join(".");
    if (path === "schemaVersion") throw new ConfigError("unsupported_version", "Use schemaVersion 1.0.", 422, path);
    throw new ConfigError("invalid_manifest", "Check the version 1.0 schema and remove unknown fields.", 422, path);
  }
  const m = out.data;
  configCheck(Buffer.byteLength(JSON.stringify(m)) <= configLimits.manifest, "Manifest too large.");
  configCheck(m.mode === "delta" || !m.removals, "Only a delta can request individual removals.", "removals");
  const all = [...m.resources, ...(m.removals ?? [])];
  configCheck(all.length <= configLimits.resources, "Too many resources.");
  configCheck(new Set(all.map(resourceKey)).size === all.length, "Duplicate resource identity.", "resources");
  for (const resource of m.resources) {
    if (resource.name) checkText(resource.name);
    if (resource.kind === "mcp-server") {
      const choices = alternatives(resource);
      configCheck(new Set(choices.map((c) => c.name)).size === choices.length, "Choose distinct endpoint names.");
      for (const { endpoint } of choices) validateEndpoint(endpoint);
    }
  }
  checkText(JSON.stringify(m));
  return m;
}

const bundlePath = z.string().min(1).max(512);
export const configPackage = z.strictObject({
  files: z
    .array(
      z.union([
        z.strictObject({ path: bundlePath, content: z.string() }),
        z.strictObject({ path: bundlePath, base64: z.string() }),
      ]),
    )
    .min(1)
    .max(configLimits.files),
});
export type ConfigPackage = z.infer<typeof configPackage>;
export function decodeBase64(text: string, maxBytes = configLimits.blob) {
  if (!text || text.length > 4 * Math.ceil(maxBytes / 3) || text.length % 4 !== 0)
    throw new ConfigError("invalid_upload", "Check the base64 encoding and file size.");
  const data = Buffer.from(text, "base64");
  if (data.length > maxBytes || data.toString("base64") !== text)
    throw new ConfigError("invalid_upload", "Supply canonical base64.");
  return data;
}
export function readPackage(data: Uint8Array): ConfigPackage {
  if (!data.length || data.length > configLimits.blob)
    throw new ConfigError("invalid_upload", "Check the package size.");
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    throw new ConfigError("invalid_upload", "Use a UTF-8 JSON file bundle.");
  }
  const result = configPackage.safeParse(decoded);
  configCheck(result.success, "Check the file bundle schema.");
  const names = new Set<string>();
  const contents = result.data;
  const cleanFiles: ConfigPackage["files"] = [];
  let last: Buffer | undefined;
  for (const file of contents.files) {
    const path = file.path;
    const encoded = Buffer.from(path);
    configCheck(
      encoded.length <= 512 &&
        path.normalize("NFC") === path &&
        path
          .split("/")
          .every(
            (part) =>
              part &&
              !part.startsWith(".") &&
              !part.endsWith(".") &&
              part.trim() === part &&
              !/^(?:con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
          ) &&
        !/[\\:*?"<>|]/.test(path) &&
        !Array.from(path).some((c) => c.charCodeAt(0) < 32) &&
        !/\.(?:key|pem|p12|env|pyc|tar|tgz|gz|zip|rar|7z)$/i.test(path),
      "Use portable relative paths without hidden files or archives.",
    );
    configCheck(!last || Buffer.compare(last, encoded) < 0, "Sort paths by UTF-8 bytes and remove duplicates.");
    last = encoded;
    const name = path.toLowerCase();
    configCheck(!names.has(name), "Duplicate file name.");
    names.add(name);
    if ("content" in file) {
      configCheck(Buffer.byteLength(file.content) <= configLimits.file, "File too large.");
      checkText(file.content);
      cleanFiles.push({ path, content: file.content });
    } else {
      configCheck(/\.(png|gif|jpe?g|webp|pdf)$/i.test(path), "Only image and PDF assets may use base64.");
      decodeBase64(file.base64, configLimits.file);
      cleanFiles.push({ path, base64: file.base64 });
    }
  }
  for (const name of names) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++)
      configCheck(!names.has(parts.slice(0, i).join("/")), "A file cannot also be a directory.");
  }
  // Matches common encoders, but refuses duplicate or ambiguous JSON keys and reordered file fields.
  configCheck(
    Buffer.from(JSON.stringify({ files: cleanFiles })).equals(data),
    "Use the canonical JSON file encoding described in the publisher guide.",
  );
  return { files: cleanFiles };
}
export function packageContents(bundle: ConfigPackage, kind: "skill" | "instructions") {
  const main = kind === "skill" ? "SKILL.md" : "INSTRUCTIONS.md";
  const file = bundle.files.find((f) => f.path === main);
  configCheck(file && "content" in file && file.content.trim(), "Missing or empty " + main + ".");
  if (kind === "instructions") {
    configCheck(
      bundle.files.length === 1 && file.content.length <= 100_000,
      "An instruction section contains only INSTRUCTIONS.md (up to 100000 characters).",
    );
    return { name: null, description: null, body: file.content, metadata: {} };
  }
  try {
    return parseSkillMarkdown(file.content);
  } catch {
    throw new ConfigError("invalid_skill", "Check the name, description and body of SKILL.md.");
  }
}
export type EffectiveNeeds = { execution: z.infer<typeof execution>; requires: ConfigRequirements };
export function requirementsFor(
  r: Extract<SourceResource, { kind: "skill" | "instructions" }>,
  front: Record<string, unknown>,
): EffectiveNeeds {
  const metadata =
    front.metadata && typeof front.metadata === "object" && !Array.isArray(front.metadata)
      ? (front.metadata as Record<string, unknown>)
      : {};
  const fromFront = (key: string) => {
    const raw = metadata[key];
    if (raw === undefined) return undefined;
    configCheck(typeof raw === "string", "Use string metadata for " + key + ".");
    const values = raw.trim().split(/[,\s]+/);
    return [...new Set(values)];
  };
  const how = execution.safeParse(r.execution ?? metadata.execution ?? "any");
  const req = configRequirements.safeParse({
    platforms: r.requires?.platforms ?? fromFront("platforms"),
    cli: r.requires?.cli ?? fromFront("requires-cli"),
    mcp: r.requires?.mcp ?? fromFront("requires-mcp"),
    tools: r.requires?.tools ?? fromFront("requires-tools"),
    anyOf: r.requires?.anyOf,
  });
  configCheck(how.success && req.success, "Check the execution mode and requirement metadata.");
  return { execution: how.data, requires: JSON.parse(JSON.stringify(req.data)) };
}
export type Availability =
  | "available"
  | "disabled"
  | "incompatible"
  | "missing-dependency"
  | "authentication-required"
  | "offline"
  | "restricted"
  | "approval-required"
  | "unknown";
export interface RuntimeAccess {
  local: boolean;
  online?: boolean;
  platform?: string;
  cli?: ReadonlySet<string>;
  mcp?: ReadonlySet<string>;
  tools?: ReadonlySet<string>;
}
/** Inputs come only from a fresh, authorized invocation, never the manifest or a client report. */
export function compatibility(needs: EffectiveNeeds, context: RuntimeAccess): Availability {
  if (needs.execution === "local" && !context.local) return "incompatible";
  function group(set: ConfigRequirements): Availability {
    if (set.cli || set.platforms) {
      if (!context.local) return "incompatible";
      if (context.online === false) return "offline";
      if (set.platforms && !context.platform) return "unknown";
      if (set.platforms && !set.platforms.some((x) => x === context.platform)) return "incompatible";
    }
    for (const key of ["cli", "mcp", "tools"] as const) {
      const want = set[key];
      if (!want?.length) continue;
      const have = context[key];
      if (!have) return "unknown";
      if (want.some((name) => !have.has(name))) return "missing-dependency";
    }
    return "available";
  }
  if (needs.execution === "local" && context.online !== true) return context.online === false ? "offline" : "unknown";
  const result = group(needs.requires);
  if (result !== "available" || !needs.requires.anyOf) return result;
  const statuses = needs.requires.anyOf.map(group);
  if (statuses.includes("available")) return "available";
  if (statuses.includes("offline")) return "offline";
  if (statuses.includes("unknown")) return "unknown";
  return statuses.find((s) => s !== "incompatible") ?? "incompatible";
}
