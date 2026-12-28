import { resolveCname, resolveTxt } from "node:dns/promises";
import type { KeyWrapper } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import { studio as s } from "@agenteschat/engine";
import { z } from "zod";
import type { AppDeps } from "./routes/app/context";
import { githubAccess } from "./routes/github-app";

const rates = z
  .object({ backend: s.amount, sandbox: s.amount, domain: s.amount, build: s.amount, deploy: s.amount })
  .strict();
const entry = z
  .object({
    rates,
    internalOnly: z.boolean().optional(),
    monthlyLimitCents: s.amount.optional(),
    summaryModel: z.string().trim().min(1).max(128).optional(),
    sandbox: s.sandboxConfig.optional(),
    cloudflare: s.cloudflareConfig.optional(),
    supabase: s.supabaseConfig.optional(),
  })
  .strict();
const organizations = z.record(s.uuid, entry);
type Settings = Pick<
  Config,
  "PUBLIC_URL" | "WORKSPACE_APPS_ORIGIN" | "WORKSPACE_APPS_PROVIDERS" | "WORKSPACE_APPS_ISSUER_KEYS" | "WORKSPACE_APPS"
>;
type Github = Parameters<typeof s.githubProvider>;
type Context = { keyWrapper: KeyWrapper; app: () => Github[0] | null | undefined; http: Github[1] };
const dns = {
  async txt(host: string) {
    return (await resolveTxt(host)).map((parts) => parts.join(""));
  },
  async cname(host: string) {
    return resolveCname(host);
  },
};
export type StudioProfiles = ReturnType<typeof resolveStudioProfiles>;
/** Explicit per-organization allow list. A missing entry cannot borrow another organization's keys.
 * Keep credentials and rate overrides outside client-facing instance flags. */
export function resolveStudioProfiles(config: Settings, options: Context) {
  const publicUrl = config.PUBLIC_URL,
    serviceOrigin = config.WORKSPACE_APPS_ORIGIN;
  const env = { publicUrl, signingKeys: config.WORKSPACE_APPS_ISSUER_KEYS };
  const cache = new Map<string, s.Providers>();
  const previews = new Map<string, z.infer<typeof s.sandboxConfig>>();
  try {
    const raw = config.WORKSPACE_APPS && config.WORKSPACE_APPS_PROVIDERS;
    const profiles = organizations.parse(raw ? JSON.parse(raw) : {});
    for (const [orgId, profile] of Object.entries(profiles)) {
      const { cloudflare, sandbox, supabase, rates } = profile;
      if (profile.internalOnly && (cloudflare || supabase))
        throw Error("Internal apps cannot provision hosted resources");
      if (cloudflare && !serviceOrigin) throw Error("missing origin");
      if (supabase && !env.signingKeys) throw Error("missing issuer");
      if (supabase) s.publicSigningKeys(env);
      if (sandbox) previews.set(orgId, sandbox);
      cache.set(orgId, {
        publicUrl,
        serviceOrigin,
        rates,
        summaryModel: profile.summaryModel,
        monthlyLimitCents: profile.monthlyLimitCents,
        internalOnly: profile.internalOnly,
        regions: supabase?.regions,
        previewConfig: sandbox,
        sandbox: sandbox ? s.sandboxProvider(sandbox, publicUrl) : undefined,
        database: supabase ? s.supabaseProvider(supabase, env) : undefined,
        hosting:
          cloudflare && serviceOrigin ? s.cloudflareHosting(cloudflare, { publicUrl, serviceOrigin }) : undefined,
      });
    }
  } catch {
    throw new Error("Check WORKSPACE_APPS_PROVIDERS and its origins, issuer and rates");
  }
  return {
    preview: (orgId: string) => previews.get(orgId),
    providers(orgId: string): s.Providers {
      if (!config.WORKSPACE_APPS) return { ...s.noProviders, publicUrl };
      const app = options.app();
      return {
        ...(cache.get(orgId) ?? { publicUrl, serviceOrigin, rates: s.zeroRates }),
        keyWrappers: [options.keyWrapper],
        dns,
        source: app ? s.githubProvider(app, options.http) : undefined,
      };
    },
  };
}
const contexts = new WeakMap<AppDeps, StudioProfiles>();
export function appProviders(d: AppDeps) {
  const cached = contexts.get(d);
  if (cached) return cached;
  const github = githubAccess(d);
  const next = resolveStudioProfiles(d.config, {
    app: () => github.app,
    http: github.http,
    keyWrapper: d.adapters.keyWrapper,
  });
  contexts.set(d, next);
  return next;
}
