import { z } from "zod";
import { randomToken, sha256 } from "../crypto";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import type { Scope } from "./access";
import { appIssuer, discoveryDocument, type IssuerSettings } from "./issuer";
import { invalid, ProviderFailure, type Recheck } from "./providers";
export const projectRef = z.string().regex(/^[a-z0-9]{20}$/);
export const supabaseConfig = z
  .object({
    organization: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    accessToken: z.string().min(20).max(2048).regex(/^\S+$/),
    regions: z
      .array(z.string().regex(/^[a-z]{2}-[a-z]+-\d$/))
      .min(1)
      .max(20),
  })
  .strict();
export type SupabaseConfig = z.infer<typeof supabaseConfig>;
const project = z.object({
  name: z.string(),
  ref: projectRef,
  region: z.string(),
  organization_slug: z.string(),
  status: z.string(),
});
export type ProjectDetails = z.infer<typeof project>;
const list = z.object({
  projects: z.array(z.object({ ref: projectRef, name: z.string(), is_branch: z.boolean() })),
  pagination: z.object({ count: z.number() }),
});
export const databaseBranch = z.object({
  id: z.uuid(),
  name: z.string(),
  project_ref: projectRef,
  parent_project_ref: projectRef,
  persistent: z.boolean(),
  is_default: z.boolean(),
  with_data: z.boolean(),
  status: z.string(),
  preview_project_status: z.string().nullish(),
});
const identity = z.object({ oidc_issuer_url: z.string().nullish(), jwks_url: z.string().nullish() });
const keyList = z.array(z.object({ type: z.string().nullish(), name: z.string(), api_key: z.string().nullish() }));
const dataKey = z.string().regex(/^sb_publishable_[a-zA-Z0-9_-]{8,200}$/);
type RequestOptions = {
  method?: "POST" | "DELETE" | "GET";
  body?: unknown;
  guard?: Recheck;
  data?: { ref: string; token: string };
  query?: URLSearchParams;
};
const base = "https://api.supabase.com/v1";
const digest = (s: Scope) => sha256(JSON.stringify(["managed-v1", s.orgId, s.appId])).slice(0, 22);
export const backendName = (s: Scope, key: string) => "workspace-" + digest(s) + "-" + sha256(key).slice(0, 16);
export const declined = () => new ProviderFailure("refused", "backend_scope");
export const waiting = (reason: string) => new ProviderFailure("waiting", reason, 5000);
export const endpoint = (ref: string) => "/projects/" + projectRef.parse(ref);
export class SupabaseApi {
  readonly config: SupabaseConfig;
  private publicKeys = new Map<string, { key: string; expires: number }>();
  constructor(
    config: SupabaseConfig,
    readonly env: IssuerSettings,
    readonly fetcher: typeof fetch = fetch,
  ) {
    this.config = supabaseConfig.parse(config);
  }
  async request<T>(path: string, shape: z.ZodType<T>, options: RequestOptions = {}): Promise<T> {
    const { method = "GET", data, body, guard, query } = options;
    if (method !== "GET" && !guard && !data) throw declined();
    const headers = new Headers({
      authorization: "Bearer " + (data ? data.token : this.config.accessToken),
      accept: "application/json",
    });
    if (data) headers.set("apikey", await this.publicKey(data.ref));
    const root = data ? "https://" + projectRef.parse(data.ref) + ".supabase.co" : base;
    if (body !== undefined && !(body instanceof FormData)) headers.set("content-type", "application/json");
    const suffix = query?.size ? "?" + query.toString() : "";
    await guard?.();
    let response: Response;
    try {
      response = await this.fetcher(root + path + suffix, {
        method,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(data ? 9000 : 45000),
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      });
    } catch {
      if (data)
        throw new ConflictError(
          "Unable to confirm the operation. Retry with the same key.",
          "app_provider_unconfigured",
        );
      throw new ProviderFailure(method === "GET" ? "busy" : "unknown", "backend_unconfirmed");
    }
    if (!response.ok) {
      const code = response.status;
      await response.body?.cancel().catch(() => {});
      if (data) {
        if ([401, 403].includes(code)) {
          this.publicKeys.delete(data.ref);
          throw new ForbiddenError();
        }
        if ([400, 404, 406, 409, 422].includes(code))
          throw new ConflictError("Check the current version of the record", "version_conflict");
        throw new ConflictError("Database unavailable, retry the same action", "app_provider_unconfigured");
      }
      if (code === 429) throw new ProviderFailure("busy", "backend_rate", 30000);
      if (code === 401 || code === 403) throw new ProviderFailure("refused", "backend_access");
      if (code === 409) throw new ProviderFailure("conflict", "backend_changed");
      if (code === 404) throw new ProviderFailure("refused", "backend_missing");
      if (code >= 500) throw new ProviderFailure(method === "GET" ? "busy" : "unknown", "backend_unconfirmed");
      throw new ProviderFailure("failed", "backend_rejected");
    }
    const text = await response.text();
    if (text.length > 6000000) throw invalid("backend_response");
    let raw: unknown;
    if (text.trim()) {
      try {
        raw = JSON.parse(text);
      } catch {
        throw new ProviderFailure("unknown", "backend_unconfirmed");
      }
    }
    const parsed = shape.safeParse(raw);
    if (!parsed.success) throw new ProviderFailure("unknown", "backend_unconfirmed");
    return parsed.data;
  }
  async publicKey(ref: string) {
    const found = this.publicKeys.get(ref);
    if (found && found.expires > Date.now()) return found.key;
    const keys = await this.request(endpoint(ref) + "/api-keys", keyList, {
      query: new URLSearchParams({ reveal: "false" }),
    });
    const key = dataKey.safeParse(keys.find((k) => k.type === "publishable")?.api_key);
    if (!key.success) throw new ValidationError("Configure a project publishable key", "app_provider_unconfigured");
    if (this.publicKeys.size > 500) this.publicKeys.clear();
    this.publicKeys.set(ref, { key: key.data, expires: Date.now() + 300000 });
    return key.data;
  }
  async existing(s: Scope, ref: string) {
    const p = await this.request(endpoint(ref), project);
    if (
      p.ref !== ref ||
      p.organization_slug !== this.config.organization ||
      !p.name.startsWith("workspace-" + digest(s) + "-") ||
      !this.config.regions.includes(p.region)
    )
      throw declined();
    if (["INIT_FAILED", "INACTIVE", "REMOVED", "PAUSED"].includes(p.status))
      throw new ProviderFailure("refused", "backend_inactive");
    if (p.status !== "ACTIVE_HEALTHY") throw waiting("backend_starting");
    return p;
  }
  async allocate(s: Scope, key: string, region: string, canStart: boolean, guard: Recheck) {
    const organization = this.config.organization;
    if (!this.config.regions.includes(region)) throw new ProviderFailure("refused", "backend_region");
    const name = backendName(s, key);
    discoveryDocument(this.env, s);
    const { projects, pagination } = await this.request("/organizations/" + organization + "/projects", list, {
      query: new URLSearchParams({ search: name, limit: "50", offset: "0" }),
    });
    const candidates = projects.filter((p) => p.name === name);
    if (pagination.count > projects.length || candidates.length > 1 || candidates[0]?.is_branch) throw declined();
    let ref = candidates[0]?.ref;
    if (!ref) {
      if (!canStart) throw new ProviderFailure("unknown", "backend_creation_unconfirmed");
      const saved = await this.request("/projects", project, {
        method: "POST",
        guard,
        body: {
          name,
          organization_slug: organization,
          region_selection: { type: "specific", code: region },
          db_pass: randomToken(42),
          auth_site_url: new URL(this.env.publicUrl).origin,
          data_api_use_api_schema: false,
          data_api_exposed_schemas: ["public"],
          data_api_revoke_default_privileges: true,
        },
      });
      if (saved.organization_slug !== organization || saved.name !== name || saved.region !== region) throw declined();
      ref = saved.ref;
    }
    const p = await this.existing(s, ref);
    if (p.region !== region || p.name !== name) throw declined();
    await this.bind(s, p.ref, guard);
    await this.publicKey(ref);
    return { projectId: p.ref, region: p.region };
  }
  async bind(s: Scope, ref: string, guard: Recheck) {
    const url = endpoint(ref) + "/config/auth/third-party-auth",
      issuer = appIssuer(this.env, s);
    const items = await this.request(url, z.array(identity));
    const same = (item: z.infer<typeof identity>) =>
      item.oidc_issuer_url === issuer && (!item.jwks_url || item.jwks_url === issuer + "/.well-known/jwks.json");
    if (items.length > 1 || items.some((item) => !same(item))) throw declined();
    if (items.length === 0) {
      const created = await this.request(url, identity, { method: "POST", guard, body: { oidc_issuer_url: issuer } });
      if (!same(created)) throw declined();
    }
  }
}
