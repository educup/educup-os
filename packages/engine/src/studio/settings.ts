import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { type Database, type Executor, eq, inArray, sql } from "@agenteschat/db";
import { z } from "zod";
import { openSecret, type SealedSecret, sealSecret } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError } from "../errors";
import {
  type Access,
  access,
  type Caller,
  checkRevision,
  domains,
  event,
  type Job,
  jobs,
  need,
  nonce,
  type Scope,
  scoped,
  scopeOf,
  secrets,
  sessionOnly,
  uuid,
  version,
} from "./access";
import { findRetry, jobSummary, releaseFor } from "./activation";
import { checkProvider, ProviderFailure, type Providers } from "./providers";
import { scheduleRates } from "./requests";
import { httpsOrigin } from "./runtime";
import { fingerprint } from "./source";

const environment = z.enum(["draft", "production"]);
const variable = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
  .refine(
    (s) =>
      !/^(?:VITE_|NEXT_PUBLIC_|PUBLIC_|SUPABASE_|CLOUDFLARE_|GITHUB_|AGENTES_|WORKSPACE_|CF_|PATH$|HOME$|NODE_|LD_|BUN_|AWS_)/.test(
        s,
      ),
  );
export const changeVariable = z
  .object({
    appId: uuid,
    environment,
    name: variable,
    expected: version,
    value: z.string().min(1).max(8192).nullable(),
  })
  .strict();
export async function environmentKeys(db: Database, actor: Caller, appId: string) {
  sessionOnly(actor);
  const a = await access(db, actor, appId);
  need(a, "configure");
  return db
    .select({
      name: secrets.name,
      version: secrets.version,
      environment: secrets.environment,
      updatedAt: secrets.updatedAt,
    })
    .from(secrets)
    .where(scoped(secrets, a.app))
    .orderBy(secrets.environment, secrets.name);
}
const associated = (s: Scope, e: string, n: string, v: number) =>
  ["studio-binding", s.orgId, s.appId, e, n, v].join("/");
export async function configureVariable(
  db: Database,
  actor: Caller,
  profiles: Providers,
  input: z.infer<typeof changeVariable>,
) {
  sessionOnly(actor);
  const { appId, name, expected, value, environment } = changeVariable.parse(input);
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "configure");
    if (environment === "production") need(a, "publish");
    const where = scoped(secrets, a.app, eq(secrets.environment, environment), eq(secrets.name, name));
    const [current] = await tx.select({ version: secrets.version }).from(secrets).where(where);
    checkRevision(current?.version ?? 0, expected);
    const version = expected + 1;
    if (value === null) await tx.delete(secrets).where(where);
    else {
      const key = checkProvider(profiles.keyWrappers?.[0], "key_wrapper");
      const encrypted = JSON.stringify(await sealSecret(key, value, associated(a.app, environment, name, version)));
      await tx
        .insert(secrets)
        .values({ ...scopeOf(a.app), name, environment, version, encrypted })
        .onConflictDoUpdate({
          target: [secrets.orgId, secrets.appId, secrets.environment, secrets.name],
          set: { version, encrypted, updatedAt: new Date() },
        });
    }
    await event(tx, actor, appId, value === null ? "remove_binding" : "set_binding", {
      revision: version,
      environment,
    });
    return { name, environment, version: value === null ? 0 : version };
  });
}
/** Server-side function binding only. Never supplied to a browser, source export or build process. */
export async function functionBindings(
  db: Executor,
  profiles: Providers,
  s: Scope,
  environment: "draft" | "production",
  names: string[],
) {
  if (!names.length) return {};
  const permitted = names.map((n) => variable.parse(n));
  const rows = await db
    .select()
    .from(secrets)
    .where(scoped(secrets, s, eq(secrets.environment, environment), inArray(secrets.name, permitted)));
  if (rows.length !== new Set(permitted).size) throw new ConflictError("Missing environment binding");
  const keys = checkProvider(profiles.keyWrappers, "key_wrapper");
  return Object.fromEntries(
    await Promise.all(
      rows.map(async (row) => [
        row.name,
        await openSecret(
          keys,
          JSON.parse(row.encrypted) as SealedSecret,
          associated(s, environment, row.name, row.version),
        ),
      ]),
    ),
  );
}

export const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .min(4)
  .max(253)
  .refine((host) => {
    const labels = host.split(".");
    return (
      labels.length >= 2 &&
      !isIP(host) &&
      labels.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
      /^[a-z]{2,63}$/.test(labels.at(-1) ?? "") &&
      !/(?:^|\.)(?:localhost|local|internal|test|example|invalid|onion|arpa)$/.test(host)
    );
  });
export const domainChange = z
  .object({ appId: uuid, hostname, action: z.enum(["add", "verify", "detach"]), key: nonce })
  .strict();
export function automaticHostname(profiles: Providers, s: Scope) {
  const service = httpsOrigin(checkProvider(profiles.serviceOrigin, "hosting"));
  const host = new URL(profiles.publicUrl);
  if (host.hostname === service.hostname || host.hostname.endsWith("." + service.hostname))
    throw new ForbiddenError("Choose an isolated app origin");
  return s.appId + "." + service.hostname;
}
const info = (row: typeof domains.$inferSelect) => ({
  hostname: row.hostname,
  status: row.status,
  checked: row.lastChecked?.toISOString() ?? null,
  records: [
    { type: "TXT", name: "_workspace-app." + row.hostname, value: row.challenge },
    { type: "CNAME", name: row.hostname, value: row.target },
  ],
});
export async function listDomains(db: Database, actor: Caller, profiles: Providers, appId: string) {
  sessionOnly(actor);
  const a = await access(db, actor, appId);
  need(a, "domains");
  const list = await db.select().from(domains).where(scoped(domains, a.app)).orderBy(domains.hostname);
  return { automatic: profiles.serviceOrigin ? automaticHostname(profiles, a.app) : null, custom: list.map(info) };
}
export async function changeDomain(
  db: Database,
  actor: Caller,
  profiles: Providers,
  input: z.infer<typeof domainChange>,
) {
  sessionOnly(actor);
  const p = domainChange.parse(input);
  const host = new URL(profiles.publicUrl).hostname;
  const { appId, hostname: h, key, action } = p;
  return db.transaction(async (tx) => {
    const a = await access(tx, actor, appId, true);
    need(a, "domains");
    const where = scoped(domains, a.app, eq(domains.hostname, h));
    const [old] = await tx.select().from(domains).where(where).for("update");
    const hash = fingerprint(p);
    const retry = await findRetry(tx, a, key, hash);
    if (retry) return jobSummary(retry);
    if (action === "add") {
      if (old) return info(old);
      checkProvider(profiles.hosting, "hosting");
      const target = automaticHostname(profiles, a.app);
      const base = new URL(profiles.serviceOrigin ?? "").hostname;
      if ([host, base].some((v) => h === v || h.endsWith("." + v) || v.endsWith("." + h)))
        throw new ForbiddenError("Choose a separate customer domain");
      const [row] = await tx
        .insert(domains)
        .values({
          ...scopeOf(a.app),
          ownerId: actor.userId,
          hostname: h,
          status: "pending",
          challenge: randomBytes(32).toString("hex"),
          target,
        })
        .onConflictDoNothing()
        .returning();
      if (!row) throw new ConflictError("This hostname cannot be used");
      await event(tx, actor, appId, "request_domain");
      return info(row);
    }
    if (!old) throw new NotFoundError();
    const [prior] = await tx
      .select()
      .from(jobs)
      .where(
        scoped(
          jobs,
          a.app,
          inArray(jobs.state, ["queued", "working", "unknown", "approval"]),
          sql`${jobs.request}->>'hostname'=${h}`,
        ),
      )
      .limit(1);
    if (prior) {
      if (action === "detach" && prior.state === "approval")
        await tx
          .update(jobs)
          .set({ state: "cancelled", updatedAt: new Date() })
          .where(scoped(jobs, a.app, eq(jobs.id, prior.id)));
      else if (action === "detach" && prior.kind !== "detach_domain")
        throw new ConflictError("Complete the outstanding domain request first");
      else return jobSummary(prior);
    }
    const kind = action === "detach" ? "detach_domain" : old.providerId ? "verify_domain" : "connect_domain";
    if (action === "detach") {
      // Stop accepting new and existing sessions locally before asking the provider to unroute.
      await tx.update(domains).set({ status: "detaching" }).where(where);
    } else if (old.status === "detaching") throw new ConflictError("This hostname is being removed");
    const estimate = scheduleRates(profiles, kind);
    const [saved] = await tx
      .insert(jobs)
      .values({
        ...scopeOf(a.app),
        kind,
        environment: "production",
        state: estimate ? "approval" : "queued",
        estimatedCents: estimate,
        actorId: actor.userId,
        requestKey: key,
        fingerprint: hash,
        request: { hostname: h, revision: a.app.revision, challenge: old.challenge },
      })
      .returning();
    if (!saved) throw new ConflictError("Missing domain request");
    await event(tx, actor, appId, kind, { jobId: saved.id });
    return jobSummary(saved);
  });
}

export async function checkedDomain(db: Executor, a: Access, j: Job) {
  need(a, "domains");
  const h = hostname.parse(j.request.hostname);
  const [row] = await db
    .select()
    .from(domains)
    .where(scoped(domains, a.app, eq(domains.hostname, h)));
  if (!row || row.challenge !== j.request.challenge || (j.kind === "detach_domain") !== (row.status === "detaching"))
    throw new NotFoundError();
  return row;
}
export async function domainReceipt(db: Database, profiles: Providers, a: Access, j: Job, guard: () => Promise<void>) {
  const row = await checkedDomain(db, a, j);
  const action = j.kind === "detach_domain" ? "detach" : j.kind === "connect_domain" ? "connect" : "verify";
  const provider = checkProvider(profiles.hosting, "hosting");
  if (action !== "detach") {
    const dns = checkProvider(profiles.dns, "dns");
    const txt = await dns.txt("_workspace-app." + row.hostname);
    if (!txt.includes(row.challenge)) throw new ProviderFailure("failed", "domain_txt_required");
    const names = await dns.cname(row.hostname);
    if (!names.some((n) => n.toLowerCase().replace(/\.$/, "") === row.target))
      throw new ProviderFailure("failed", "domain_alias_required");
  }
  const live = action !== "detach" && a.app.releaseId ? await releaseFor(db, a.app, a.app.releaseId) : null;
  const result = await provider.domain(
    scopeOf(a.app),
    {
      action,
      hostname: row.hostname,
      challenge: row.challenge,
      providerId: row.providerId ?? undefined,
      deployment: live?.providerId ?? undefined,
    },
    guard,
  );
  const domainState = result.state;
  if (
    result.target !== row.target ||
    (action === "detach") !== (result.state === "detached") ||
    (domainState === "active" && !result.providerId)
  )
    throw new ProviderFailure("unknown", "domain_unconfirmed");
  return result;
}
