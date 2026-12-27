import { z } from "zod";
import { sha256 } from "../crypto";
import { ValidationError } from "../errors";
import { syntaxError } from "../file-syntax";
import { canonicalJson, type JsonSchema } from "../tools/json-schema";
import { type Files, label } from "./access";
import { schedules } from "./events";
import { functionPlan, functionsList } from "./expressions";
import { connectionList } from "./permissions";
import { checkTree, fileOf, filePath, fingerprint, safeFile, sortedFiles } from "./source";

const symbol = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
const envName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const tool = z
  .object({
    id: symbol,
    description: label,
    handler: z.enum(["list", "get", "create", "update", "decide", "delete"]),
    collection: symbol,
    permission: z.enum(["run", "records", "team", "decide"]),
    input: filePath,
    output: filePath,
    approval: z.enum(["required", "none"]),
    enabled: z.boolean(),
  })
  .strict()
  .superRefine((t, c) => {
    const write = !["get", "list"].includes(t.handler);
    if (write && (t.approval !== "required" || !["records", "decide"].includes(t.permission)))
      c.addIssue({ code: "custom", message: "Writes need a business permission and an approval" });
    if ((t.handler === "decide") !== (t.permission === "decide"))
      c.addIssue({ code: "custom", message: "Only a team decision can use the decision permission" });
  });
const command = z.array(z.string().min(1).max(512)).min(1).max(32);
export const projectManifest = z
  .object({
    version: z.literal(1),
    name: label,
    stack: z.enum(["static", "vite", "custom"]),
    output: filePath,
    entry: filePath,
    commands: z
      .object({ install: command, dev: command, build: command, test: command, lint: command, typecheck: command })
      .strict()
      .optional(),
    functions: functionsList.optional(),
    schedules: schedules.optional(),
    connections: connectionList.optional(),
    environment: z.array(envName).max(50).default([]),
    tools: z.array(tool).max(32).default([]),
    publicRoutes: z.array(filePath).max(128).default([]),
    permissions: z
      .array(z.enum(["identity", "notifications", "navigation", "directory", "data", "storage", "realtime"]))
      .max(7)
      .default([]),
  })
  .strict();
export type Manifest = z.infer<typeof projectManifest>;
export type Operation = Manifest["tools"][number] & { inputSchema: JsonSchema; outputSchema: JsonSchema };
export type Prepared = {
  manifest: Manifest;
  operations: Operation[];
  artifact: string;
  digest: string;
  migrationHashes: Files;
};

export function readManifest(files: Files) {
  const data = fileOf(files, "app.yaml");
  if (!data || Buffer.byteLength(data) > 64_000) throw new ValidationError("Add a version 1 app.yaml");
  try {
    const value = projectManifest.parse(Bun.YAML.parse(data));
    if (value.functions) functionPlan(value.functions, files);
    if (value.permissions.includes("storage") && !value.permissions.includes("identity"))
      throw new Error("Storage requires identity");
    if (value.permissions.includes("realtime") && !value.permissions.includes("data"))
      throw new Error("Watching a collection requires data");
    if (new Set(value.tools.map((t) => t.id)).size !== value.tools.length) throw new Error("duplicate operation");
    if (
      value.stack !== "static" &&
      (!value.commands ||
        !["bun.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"].some((lock) => fileOf(files, lock)))
    )
      throw new Error("missing build contract");
    return value;
  } catch {
    throw new ValidationError("Check the app.yaml version, tool policy, build commands and lockfile");
  }
}

const supported = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "enum",
  "description",
]);
/** Only accept the subset enforced by the workspace's JSON validator. No remote refs or execution. */
function schemaNode(value: unknown, depth = 0): JsonSchema {
  if (depth > 6 || !value || Array.isArray(value) || typeof value !== "object")
    throw new ValidationError("Unsupported tool schema");
  const s = value as JsonSchema;
  if (
    Object.keys(s).some((k) => !supported.has(k)) ||
    !["object", "array", "string", "integer", "number", "boolean", "null"].includes(String(s.type)) ||
    typeof s.type !== "string"
  )
    throw new ValidationError("Unsupported schema keyword or type");
  if (s.enum !== undefined && (!Array.isArray(s.enum) || s.enum.some((v) => typeof v === "object")))
    throw new ValidationError("Use scalar enums");
  for (const key of ["minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems"]) {
    if (s[key] !== undefined && (typeof s[key] !== "number" || !Number.isFinite(s[key])))
      throw new ValidationError("Invalid schema bounds");
  }
  if (s.type === "object") {
    if (
      !s.properties ||
      typeof s.properties !== "object" ||
      Array.isArray(s.properties) ||
      s.additionalProperties !== false
    )
      throw new ValidationError("Declare a closed set of properties");
    const entries = Object.entries(s.properties);
    if (entries.length > 64) throw new ValidationError("Too many schema properties");
    for (const [name, child] of entries) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) || ["constructor", "prototype"].includes(name))
        throw new ValidationError("Invalid property name");
      schemaNode(child, depth + 1);
    }
    if (
      s.required !== undefined &&
      (!Array.isArray(s.required) ||
        s.required.some((k) => typeof k !== "string" || !Object.hasOwn(s.properties as object, k)))
    )
      throw new ValidationError("Check required property names");
  }
  if (s.type === "array") schemaNode(s.items, depth + 1);
  return s;
}
function schemaAt(files: Files, path: string) {
  const content = fileOf(files, path);
  if (!content || content.length > 16_384) throw new ValidationError("Missing or oversized operation schema");
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new ValidationError("Expected a JSON schema");
  }
  const node = schemaNode(value);
  if (node.type !== "object") throw new ValidationError("Tool inputs and outputs must be objects");
  return node;
}
export function operations(files: Files, manifest: Manifest): Operation[] {
  const result = manifest.tools.map((t) => ({
    ...t,
    inputSchema: schemaAt(files, t.input),
    outputSchema: schemaAt(files, t.output),
  }));
  if (Buffer.byteLength(canonicalJson(result)) > 256_000) throw new ValidationError("Tool catalog exceeds its limit");
  return result;
}

export function migrationsOf(files: Files) {
  return Object.fromEntries(
    sortedFiles(files)
      .filter((p) => /^(?:supabase\/)?migrations\/[^/]+\.sql$/i.test(p))
      .map((path) => [path, sha256(files[path] ?? "")]),
  );
}
export function compatibleHistory(previous: Files, next: Files) {
  return Object.entries(previous).every(([key, value]) => next[key] === value);
}
export function planMigrations(previous: Files, files: Files) {
  const next = migrationsOf(files);
  if (!compatibleHistory(previous, next))
    throw new ValidationError("Existing migrations are immutable. Add a forward repair");
  const last = sortedFiles(previous).at(-1);
  const added = sortedFiles(next).filter((name) => !Object.hasOwn(previous, name));
  if (last && added.some((name) => name <= last)) throw new ValidationError("Append migrations in order");
  const review = added.filter((name) =>
    /\b(?:drop|truncate|delete|rename|revoke|cascade|disable|alter\s+column)\b/i.test(files[name] ?? ""),
  );
  return { next, added, review };
}

const hiddenOutput =
  /(?:^|\/)\.|(?:^|\/)(?:app\.yaml|AGENTS\.md|secrets|migrations|schemas|supabase|node_modules)(?:\/|$)|\.(?:map|sql|env|toml|pem|key)$/i;
export async function prepare(files: Files, built?: Files): Promise<Prepared> {
  checkTree(files);
  const manifest = readManifest(files);
  const prefix = manifest.output + "/";
  if (manifest.stack !== "static" && !built)
    throw new ValidationError("This revision requires a remote build", "app_build_required");
  const output =
    built ??
    Object.fromEntries(
      sortedFiles(files)
        .filter((p) => p.startsWith(prefix))
        .map((p) => [p.slice(prefix.length), files[p] ?? ""]),
    );
  checkTree(output);
  const entry = fileOf(output, manifest.entry);
  if (!entry || !manifest.entry.endsWith(".html")) throw new ValidationError("Missing frontend entry point");
  for (const path of sortedFiles(output)) {
    if (
      hiddenOutput.test(path) ||
      !safeFile(path) ||
      !/\.(?:html|m?js|json|css|svg|txt|webmanifest|xml|csv|md)$/i.test(path)
    )
      throw new ValidationError("Only deploy web assets from the output directory");
    if (/\.(m?js|json)$/.test(path) && (await syntaxError(path, output[path] ?? "")))
      throw new ValidationError("Frontend syntax error", "app_build_failed", { paths: [path] });
  }
  for (const path of manifest.publicRoutes)
    if (!Object.hasOwn(output, path)) throw new ValidationError("Missing public route");
  // Publication always uses the exact output bytes. No application command runs in the workspace process.
  const artifact = canonicalJson(output);
  return {
    manifest,
    operations: operations(files, manifest),
    artifact,
    digest: sha256(artifact),
    migrationHashes: migrationsOf(files),
  };
}

export function inspectRepository(files: Files) {
  const info = checkTree(files);
  const lockfiles = ["bun.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"].filter((f) =>
    Object.hasOwn(files, f),
  );
  const workflows = sortedFiles(files).filter((p) => p.startsWith(".github/workflows/"));
  const warnings: string[] = [];
  let manifest: Manifest | undefined;
  try {
    manifest = readManifest(files);
  } catch {
    warnings.push("manifest");
  }
  const packages = fileOf(files, "package.json");
  let pkg: Record<string, unknown> = {};
  if (packages)
    try {
      pkg = JSON.parse(packages) ?? {};
    } catch {
      warnings.push("package");
    }
  const scripts =
    typeof pkg.scripts === "object" && pkg.scripts !== null ? (pkg.scripts as Record<string, unknown>) : {};
  const stack =
    manifest?.stack ??
    (sortedFiles(files).some((f) => /^vite\.config\./.test(f)) ? "vite" : packages ? "custom" : "static");
  if (workflows.length) warnings.push("workflows");
  if (!lockfiles.length && stack !== "static") warnings.push("lockfile");
  if (lockfiles.length > 1) warnings.push("multiple_lockfiles");
  if (manifest?.environment.length) warnings.push("configuration");
  if (!manifest && stack !== "static") warnings.push("build_contract");
  return {
    ...info,
    stack,
    lockfiles,
    workflows,
    warnings,
    environment: manifest?.environment ?? [],
    migrations: sortedFiles(migrationsOf(files)),
    build: manifest?.commands?.build ?? (typeof scripts.build === "string" ? scripts.build.slice(0, 256) : null),
    output: manifest?.output ?? (stack === "vite" ? "dist" : null),
    digest: fingerprint(files),
  };
}
