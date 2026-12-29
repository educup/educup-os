import { readCapped } from "@agenteschat/adapters";
import { z } from "zod";
import { ForbiddenError, ValidationError } from "../errors";
import { id, parse, region, type SupportDeps } from "./policy";

export class ProviderError extends Error {
  constructor(
    readonly status: number,
    readonly after = 0,
  ) {
    super("Intercom could not complete this request.");
  }
  get code() {
    return this.status === 429
      ? "rate_limited"
      : this.status === 401
        ? "reconnect"
        : this.status === 403
          ? "grant_required"
          : this.status === 404
            ? "gone"
            : this.status === 422 || this.status === 400
              ? "provider_refused"
              : "provider_unavailable";
  }
}
export type Region = z.infer<typeof region>;
export const origin = (zone: Region, app = false) =>
  `https://${app ? "app" : "api"}${zone === "us" ? "" : "." + parse(region, zone)}.intercom.${app ? "com" : "io"}`;
function retry(res: Response) {
  const now = Date.now();
  const date = Number(res.headers.get("x-ratelimit-reset")) * 1000;
  const delay = Number(res.headers.get("retry-after")) * 1000;
  return Math.min(
    3_600_000,
    Math.max(1000, Number.isFinite(date) ? date - now : 0, Number.isFinite(delay) ? delay : 0),
  );
}
export type Api = ReturnType<typeof intercom>;
export type Call = {
  preview?: boolean;
  method?: "POST" | "GET" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
};
async function response(fetcher: typeof fetch, url: string, headers: Record<string, string>, params: Call) {
  const method = params.method ?? (params.body === undefined ? "GET" : "POST");
  const timeout = AbortSignal.timeout(20_000);
  const signal = params.signal ? AbortSignal.any([timeout, params.signal]) : timeout;
  try {
    const res = await fetcher(url, {
      method,
      headers: { ...headers, Accept: "application/json", "Content-Type": "application/json" },
      body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
      redirect: "error",
      signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new ProviderError(res.status, retry(res));
    }
    if (res.status === 204) return {};
    const data = await readCapped(res, 12 * 1024 * 1024);
    if (!data) throw new ProviderError(502);
    return JSON.parse(new TextDecoder().decode(data)) as unknown;
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(503);
  }
}
/** Paths are constructed by this adapter. Never follow a pagination, attachment or redirect URL with credentials. */
export function intercom(deps: Pick<SupportDeps, "http">, zone: Region, token: string) {
  const base = origin(zone);
  return async (path: string, params: Call = {}) => {
    if (!/^\/[a-z_]/.test(path) || path.includes("..") || path.includes("\\") || new URL(path, base).origin !== base)
      throw new ForbiddenError();
    return response(
      deps.http ?? fetch,
      base + path,
      { "Intercom-Version": params.preview ? "Preview" : "2.19", Authorization: `Bearer ${token}` },
      params,
    );
  };
}
export async function exchange(deps: SupportDeps, code: string) {
  if (!deps.clientId || !deps.clientSecret) throw new ForbiddenError();
  // OAuth token exchange has one global endpoint, even for regional authorization screens.
  const data = await response(
    deps.http ?? fetch,
    "https://api.intercom.io/auth/eagle/token",
    {},
    { body: { client_id: deps.clientId, client_secret: deps.clientSecret, code } },
  );
  return parse(z.object({ access_token: z.string().min(1).max(8192) }), data).access_token;
}
export const external = z.union([id, z.number().int().positive().safe().transform(String)]);
export const admin = z.object({
  id: external,
  name: z.string().nullish(),
  has_inbox_seat: z.boolean().nullish(),
  team_ids: z.array(external).nullish(),
  away_mode_enabled: z.boolean().nullish(),
});
export const team = z.object({ id: external, name: z.string().nullish() });
export const who = admin.extend({
  app: z.object({ id_code: id, name: z.string().max(256), region: z.string().nullish() }),
});
export const directorySchema = z.object({
  me: who,
  teams: z.array(team),
  admins: z.array(admin),
  missing: z.array(z.string()),
});
export type Directory = z.infer<typeof directorySchema>;
export async function identity(api: Api, appId?: string) {
  const me = parse(who, await api("/me"));
  if (appId && me.app.id_code !== appId) throw new ForbiddenError("The Intercom workspace does not match.");
  return me;
}
export async function directory(api: Api, appId?: string): Promise<Directory> {
  const me = await identity(api, appId);
  const missing: string[] = [];
  async function list<T>(key: string, shape: z.ZodType<T>) {
    try {
      const result = parse(z.record(z.string(), z.unknown()), await api("/" + key));
      return parse(z.array(shape).max(2000), result[key]);
    } catch (e) {
      if (e instanceof ProviderError && (e.status === 403 || e.status === 404)) {
        missing.push(key);
        return [];
      }
      throw e;
    }
  }
  const teams = await list("teams", team);
  const admins = await list("admins", admin);
  if (!admins.some((x) => x.id === me.id)) admins.push(me);
  return { me, teams, admins, missing };
}
export function ensureSender(me: z.infer<typeof who>, providerId: string | null) {
  if (!providerId || providerId !== me.id || me.has_inbox_seat !== true)
    throw new ForbiddenError("A verified Intercom sender with an inbox seat is required.");
}
/** Only primitive values for named fields survive normalization. Strings are always rendered as text. */
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(object) : []);
export const word = (x: unknown, max = 240) => (typeof x === "string" ? x.slice(0, max) : "");
export const keyOf = (x: unknown) => external.safeParse(x).data ?? null;
export const epoch = (x: unknown) =>
  typeof x === "number" && Number.isSafeInteger(x) && x > 0 && x < 10_000_000_000 ? x : null;
export const flat = (value: unknown) =>
  Object.fromEntries(
    Object.entries(object(value))
      .filter(
        ([k, v]) =>
          k.length <= 150 &&
          !["constructor", "__proto__", "prototype"].includes(k) &&
          ["string", "number", "boolean"].includes(typeof v),
      )
      .slice(0, 128)
      .map(([k, v]) => [k, typeof v === "string" ? word(v, 2000) : (v as number | boolean)]),
  );
export const publicUrl = (x: unknown) => {
  if (typeof x !== "string" || x.length > 8192) return null;
  try {
    const u = new URL(x);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
};
export const targetId = (v: unknown) => {
  const key = keyOf(v);
  if (!key) throw new ValidationError("Intercom returned an invalid identifier.");
  return key;
};
