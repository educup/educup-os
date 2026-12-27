import { readCapped } from "@agenteschat/adapters";
import { z } from "zod";
import { sha256 } from "../crypto";
import { canonicalJson } from "../tools/json-schema";
import type { Files, Scope } from "./access";
import { edgeProgram } from "./edge";
import { type HostingProvider, invalid, ProviderFailure, type Recheck } from "./providers";
import { httpsOrigin } from "./runtime";
import { checkTree, sortedFiles } from "./source";

const cfId = z.string().regex(/^[a-f0-9]{32}$/);
const opaque = z.string().regex(/^[a-z0-9-]{1,72}$/i);
export const cloudflareConfig = z
  .object({
    token: z.string().min(24),
    account: cfId,
    zone: cfId,
    customHostnames: z.boolean().default(false),
  })
  .strict();
export type CloudflareConfig = z.infer<typeof cloudflareConfig>;
export type CloudflareEnv = {
  publicUrl: string;
  serviceOrigin: string;
  fetcher?: typeof fetch;
  delay?: (ms: number) => Promise<void>;
};
const enc = encodeURIComponent;
export class CloudflareApi {
  readonly request: typeof fetch;
  constructor(
    readonly config: CloudflareConfig,
    fetcher?: typeof fetch,
  ) {
    this.request = fetcher ?? fetch;
  }
  get account() {
    return "/accounts/" + this.config.account;
  }
  get zone() {
    return "/zones/" + this.config.zone;
  }
  async api<S extends z.ZodType>(
    path: string,
    type: S,
    options: {
      guard?: Recheck;
      method?: "POST" | "GET" | "PUT" | "PATCH" | "DELETE";
      data?: unknown;
      bearer?: string;
      missing?: boolean;
    } = {},
  ): Promise<z.output<S> | null> {
    const { method = "GET", guard, data } = options;
    if (!path.startsWith(this.account + "/") && !path.startsWith(this.zone + "/")) throw invalid("provider_scope");
    if (method !== "GET" && !guard) throw invalid("provider_guard");
    await guard?.();
    const form = data instanceof FormData;
    let res: Response;
    try {
      res = await this.request("https://api.cloudflare.com/client/v4" + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(45_000),
        headers: {
          authorization: "Bearer " + (options.bearer ?? this.config.token),
          ...(!form && data !== undefined ? { "content-type": "application/json" } : {}),
        },
        body: form ? data : data === undefined ? undefined : JSON.stringify(data),
      });
    } catch {
      throw new ProviderFailure(method === "GET" ? "busy" : "unknown", "cloudflare_unreachable");
    }
    if (options.missing && res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 429) throw new ProviderFailure("busy", "cloudflare_rate", 30000);
      if (res.status === 401 || res.status === 403) throw new ProviderFailure("refused", "cloudflare_access");
      if (res.status === 409) throw new ProviderFailure("conflict", "cloudflare_changed");
      throw new ProviderFailure(res.status >= 500 ? "unknown" : "failed", "cloudflare_request");
    }
    if (res.status === 204) return null;
    const bytes = await readCapped(res, 3_000_000);
    if (!bytes) throw new ProviderFailure("unknown", "cloudflare_response");
    try {
      const { success, result } = JSON.parse(Buffer.from(bytes).toString());
      if (success !== true) throw new Error();
      return type.parse(result);
    } catch {
      throw new ProviderFailure("unknown", "cloudflare_response");
    }
  }
}
function unwrap<T>(value: T | null): T {
  if (value === null) throw invalid("cloudflare_response");
  return value;
}
const media: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  mjs: "text/javascript",
  css: "text/css",
  xml: "application/xml",
  svg: "image/svg+xml",
  json: "application/json",
  webmanifest: "application/manifest+json",
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
};
const assetMarker = "_workspace_asset.txt";
export async function uploadAssets(api: CloudflareApi, script: string, files: Files, digest: string, guard: Recheck) {
  checkTree(files);
  if (
    sha256(canonicalJson(files)) !== digest ||
    Object.keys(files).some((p) => /^_workspace(?:\/|_asset[.]txt$)/i.test(p))
  )
    throw invalid("invalid_deployment");
  const all = { ...files, [assetMarker]: digest } as Files;
  const objects = new Map<string, { content: string; type: string }>();
  const manifest = Object.fromEntries(
    sortedFiles(all).map((path) => {
      const content = all[path] ?? "";
      const ext = path.split(".").pop()?.toLowerCase() ?? "";
      const type = media[ext];
      if (!type) throw invalid("unsupported_asset");
      const hash = sha256(ext + "\0" + content).slice(0, 32);
      objects.set(hash, { content, type });
      return ["/" + path, { hash, size: Buffer.byteLength(content) }];
    }),
  );
  const upload = unwrap(
    await api.api(
      script + "/assets-upload-session",
      z.object({ jwt: z.string().min(1), buckets: z.array(z.array(z.string())) }),
      { guard, method: "POST", data: { manifest } },
    ),
  );
  let completion = upload.buckets.length ? undefined : upload.jwt;
  for (const bucket of upload.buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const file = objects.get(hash);
      if (!file) throw invalid("cloudflare_manifest");
      form.append(hash, new Blob([Buffer.from(file.content).toString("base64")], { type: file.type }), hash);
    }
    const token = unwrap(
      await api.api(api.account + "/workers/assets/upload?base64=true", z.object({ jwt: z.string().optional() }), {
        method: "POST",
        data: form,
        guard,
        bearer: upload.jwt,
      }),
    );
    completion = token.jwt ?? completion;
  }
  if (!completion) throw new ProviderFailure("unknown", "cloudflare_assets_incomplete");
  return completion;
}
const version = z.object({ id: opaque, annotations: z.record(z.string(), z.string()).optional() });
const listVersions = z.object({ items: z.array(version) });
const routing = z.object({ id: opaque, pattern: z.string(), script: z.string().optional() });
const deployment = z.object({
  id: opaque,
  versions: z.array(z.object({ version_id: opaque, percentage: z.number() })),
});
const metadata = z.object({ tags: z.array(z.string()).nullish() });
const host = z.object({
  id: opaque,
  hostname: z.string(),
  status: z.string(),
  ssl: z.object({ status: z.string() }).optional(),
  custom_metadata: z.record(z.string(), z.unknown()).nullish(),
});
function bundle(code: string, settings: Record<string, unknown>) {
  const form = new FormData();
  form.append("metadata", JSON.stringify({ main_module: "index.mjs", compatibility_date: "2026-03-15", ...settings }));
  form.append("index.mjs", new Blob([code], { type: "application/javascript+module" }), "index.mjs");
  return form;
}
export const workerName = (s: Scope) => "workspace-" + s.appId.replaceAll("-", "");
export const ownerTag = (s: Scope) => "app-" + sha256(s.orgId + "/" + s.appId).slice(0, 24);
const conflict = () => new ProviderFailure("conflict", "cloudflare_changed");
const pending = () => new ProviderFailure("unknown", "cloudflare_propagating");
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function lastDeployment(api: CloudflareApi, path: string) {
  const current = unwrap(await api.api(path + "/deployments", z.object({ deployments: z.array(deployment) })))
    .deployments[0];
  if (!current) return null;
  if (current.versions.length !== 1 || current.versions[0]?.percentage !== 100) throw conflict();
  return current.versions[0].version_id;
}
async function assign(api: CloudflareApi, path: string, next: string, guard: Recheck) {
  return unwrap(
    await api.api(path + "/deployments", z.object({ id: opaque }), {
      method: "POST",
      guard,
      data: { strategy: "percentage", versions: [{ version_id: next, percentage: 100 }] },
    }),
  );
}
async function ensureIsolated(api: CloudflareApi, s: Scope, path: string, guard: Recheck) {
  const tag = ownerTag(s);
  const settings = await api.api(path + "/settings", metadata, { missing: true });
  if (settings && !settings.tags?.includes(tag)) throw conflict();
  if (!settings) {
    // Bootstrap has no traffic, data, environment bindings, credentials or application code.
    await api.api(path, z.unknown(), {
      method: "PUT",
      guard,
      data: bundle("export default {fetch(){return new Response(null,{status:404})}}", {
        tags: [tag],
        annotations: { "workers/tag": "initial" },
      }),
    });
    if (!(await api.api(path + "/settings", metadata))?.tags?.includes(tag)) throw conflict();
  }
  const status = z.object({ enabled: z.boolean(), previews_enabled: z.boolean().optional() });
  const direct = unwrap(await api.api(path + "/subdomain", status));
  if (direct.enabled || direct.previews_enabled) {
    const after = unwrap(
      await api.api(path + "/subdomain", status, {
        method: "POST",
        guard,
        data: { enabled: false, previews_enabled: false },
      }),
    );
    if (after.enabled || after.previews_enabled) throw invalid("cloudflare_subdomain");
  }
}
async function ensureRoute(api: CloudflareApi, s: Scope, host: string, guard: Recheck) {
  const pattern = host + "/*",
    script = workerName(s),
    path = api.zone + "/workers/routes";
  const routes = unwrap(await api.api(path, z.array(routing)));
  const existing = routes.find((route) => route.pattern.replace(/^https?:\/\//, "") === pattern);
  if (existing) {
    if (existing.script !== script) throw conflict();
    return;
  }
  await api.api(path, z.object({ id: opaque }), { method: "POST", data: { pattern, script }, guard });
}
async function sameRevision(fetcher: typeof fetch, origin: string, revision: string) {
  const read = async (p: string) => {
    const res = await fetcher(origin + "/_workspace/" + p + "?verify=" + crypto.randomUUID(), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(4000),
      headers: { "cache-control": "no-cache" },
    });
    const data = await readCapped(res, 128);
    return res.ok && !!data && Buffer.from(data).toString() === revision;
  };
  try {
    return (await Promise.all([read("version"), read("asset")])).every(Boolean);
  } catch {
    return false;
  }
}

export function cloudflareHosting(config: CloudflareConfig, env: CloudflareEnv): HostingProvider {
  const c = cloudflareConfig.parse(config);
  const api = new CloudflareApi(c, env.fetcher);
  const root = httpsOrigin(env.serviceOrigin).hostname;
  const platform = new URL(env.publicUrl);
  if (platform.protocol !== "https:" || platform.hostname === root || platform.hostname.endsWith("." + root))
    throw invalid("hosting_origin");
  const hostname = (s: Scope) => s.appId + "." + root;
  return {
    async deploy(s, input, guard) {
      const origin = "https://" + hostname(s),
        script = api.account + "/workers/scripts/" + workerName(s),
        marker = ownerTag(s);
      if (sha256(canonicalJson(input.files)) !== input.digest) throw invalid("invalid_deployment");
      await ensureIsolated(api, s, script, guard);
      const tag = "r-" + sha256(input.key + ":" + input.digest).slice(0, 28);
      const previous = await lastDeployment(api, script);
      let target = input.restore;
      if (target) {
        const restore = unwrap(await api.api(script + "/versions/" + opaque.parse(target), version));
        if (restore.id !== target || restore.annotations?.["workers/message"] !== input.digest)
          throw invalid("rollback_missing");
      } else {
        const versions = unwrap(await api.api(script + "/versions?per_page=100", listVersions));
        target = versions.items.find(
          (v) => v.annotations?.["workers/tag"] === tag && v.annotations["workers/message"] === input.digest,
        )?.id;
      }
      if (previous && previous !== target && previous !== input.previous) {
        if (input.previous) throw conflict();
        const check = unwrap(await api.api(script + "/versions/" + previous, version));
        if (check.annotations?.["workers/tag"] !== "initial") throw conflict();
      }
      if (!target) {
        const jwt = await uploadAssets(api, script, input.files, input.digest, guard);
        const entry = String(input.manifest.entry);
        if (!Object.hasOwn(input.files, entry)) throw invalid("invalid_deployment");
        const paths = Object.keys(input.files);
        const publicRoutes = z.array(z.string()).parse(input.manifest.publicRoutes ?? []);
        const worker = edgeProgram({
          ...s,
          origin: platform.origin,
          identity: marker,
          entry,
          paths,
          publicRoutes,
          audience: input.audience,
          digest: input.digest,
        });
        const form = bundle(worker, {
          tags: [marker],
          annotations: { "workers/tag": tag, "workers/message": input.digest },
          bindings: [{ type: "assets", name: "ASSETS" }],
          assets: { jwt, config: { html_handling: "none", not_found_handling: "none", run_worker_first: true } },
        });
        target = unwrap(await api.api(script + "/versions", version, { method: "POST", guard, data: form })).id;
      }
      await ensureRoute(api, s, hostname(s), guard);
      const check = await lastDeployment(api, script);
      if (check !== target) {
        if (check !== previous) throw conflict();
        await assign(api, script, target, guard);
      }
      // The API can acknowledge a deployment while the edge and its static assets still disagree.
      let consecutive = 0;
      for (let attempt = 0; attempt < 10; attempt++) {
        if (attempt) await (env.delay ?? wait)(Math.min(250 * 2 ** attempt, 3000));
        const ok = await sameRevision(api.request, origin, input.digest);
        consecutive = ok ? consecutive + 1 : 0;
        if (consecutive >= 2 && (await lastDeployment(api, script)) === target)
          return { verified: true, origin, deployment: target, digest: input.digest };
      }
      if (previous && previous !== target && (await lastDeployment(api, script)) === target) {
        await assign(api, script, previous, guard);
        if ((await lastDeployment(api, script)) === previous)
          throw new ProviderFailure("failed", "cloudflare_restored");
      }
      throw pending();
    },
    async domain(s, input, guard) {
      if (!c.customHostnames) throw new ProviderFailure("unconfigured", "domain_setup");
      const apiPath = api.zone + "/custom_hostnames",
        target = hostname(s),
        owner = ownerTag(s);
      const match = sha256(input.challenge).slice(0, 32);
      let saved = input.providerId
        ? await api.api(apiPath + "/" + opaque.parse(input.providerId), host, { missing: true })
        : unwrap(await api.api(apiPath + "?hostname=" + enc(input.hostname), z.array(host))).find(
            (h) => h.hostname === input.hostname,
          );
      if (!saved && input.action === "connect") {
        saved = unwrap(
          await api.api(apiPath, host, {
            method: "POST",
            guard,
            data: {
              hostname: input.hostname,
              ssl: { method: "http", type: "dv" },
              custom_metadata: { workspace_app: s.appId, workspace_owner: owner, workspace_claim: match },
            },
          }),
        );
      }
      if (!saved) {
        if (input.action === "detach") return { state: "detached", target };
        throw conflict();
      }
      if (
        saved.hostname !== input.hostname ||
        saved.custom_metadata?.workspace_owner !== owner ||
        saved.custom_metadata?.workspace_claim !== match
      )
        throw conflict();
      if (input.action === "detach") {
        await api.api(apiPath + "/" + saved.id, z.unknown(), { method: "DELETE", guard });
        return { state: "detached", target };
      }
      const state =
        saved.status === "active" && saved.ssl?.status === "active"
          ? "active"
          : ["blocked", "deleted", "moved"].includes(saved.status)
            ? "failed"
            : "certificate";
      return { target, providerId: saved.id, state };
    },
  };
}
