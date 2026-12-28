import { ForbiddenError, NotFoundError, studio as s, ValidationError } from "@agenteschat/engine";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../../http/client-ip";
import { appProviders } from "../../studio-providers";
import { type AppDeps, createAppRouter, requireSession } from "./context";

const select = z.object({ appId: s.uuid }).strict();
const handle = select.extend({ token: z.string().max(128) });
const bridge = handle.extend({ input: s.bridgeRequest });
const publishDecision = select.extend({ id: s.uuid, approval: s.sha, approve: z.boolean() });
const archive = select.extend({ expected: s.version });
const component = select.extend({ item: z.string().max(128).optional() });
const prefer = select.extend({
  favorite: z.boolean().optional(),
  pinned: z.boolean().optional(),
  opened: z.literal(true).optional(),
});
const envOf = (d: AppDeps) => ({
  publicUrl: d.config.PUBLIC_URL,
  serviceOrigin: d.config.WORKSPACE_APPS_ORIGIN,
  signingKeys: d.config.WORKSPACE_APPS_ISSUER_KEYS,
});
const command = z
  .object({ action: z.string().min(1).max(48), input: z.record(z.string(), z.unknown()).default({}) })
  .strict();

async function json(c: Context) {
  if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new ValidationError("Send a JSON request");
  try {
    return await c.req.json<unknown>();
  } catch {
    throw new ValidationError("Send valid JSON");
  }
}

async function validated<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (e) {
    if (e instanceof z.ZodError)
      throw new ValidationError("Check the application fields", "invalid_request", {
        fields: e.issues.slice(0, 8).map((i) => i.path.join(".")),
      });
    throw e;
  }
}
const noCache = (c: Context) => {
  c.header("cache-control", "private, no-store");
  c.header("referrer-policy", "no-referrer");
  c.header("x-content-type-options", "nosniff");
};

export async function consoleAction(d: AppDeps, actor: s.Caller, message: unknown): Promise<unknown> {
  s.sessionOnly(actor);
  const { action, input: p } = command.parse(message);
  const db = d.db,
    env = envOf(d);
  const profiles = appProviders(d).providers(actor.orgId);
  const availability = s.availability(profiles);
  const planned = () => s.project.parse({ framework: availability.defaultFramework, ...p });
  const source = (type: "tree" | "read" | "search" | "archive") =>
    s.inspectSource(db, actor, s.readSource.parse(p), type);
  const runtime = (h: z.infer<typeof handle>) =>
    s.runtimeActor(db, env, { orgId: actor.orgId, appId: h.appId }, h.token, new URL(env.publicUrl).origin, actor);
  switch (action) {
    case "catalog": {
      const catalog = await s.catalog(db, actor, s.catalogQuery.parse(p));
      return {
        ...catalog,
        providers: availability,
        ...(catalog.policy && profiles.monthlyLimitCents !== undefined
          ? { hostLimitCents: profiles.monthlyLimitCents }
          : {}),
      };
    }
    case "policy":
      return s.savePolicy(db, actor, s.catalogPolicy.parse(p), profiles);
    case "plan":
      return { ...(await s.proposal(db, actor, planned(), profiles)), providers: availability };
    case "create":
      return s.createProject(db, actor, planned(), undefined, profiles);
    case "repository-options":
      return s.repositoryOptions(db, actor, profiles);
    case "repository-inspect":
      return s.inspectSourceRepo(db, actor, profiles, s.repoInput.parse(p));
    case "repository-import":
      return s.importProject(db, actor, profiles, s.intake.parse(p));
    case "repository-link":
      return s.linkSource(db, actor, profiles, s.repoLink.parse(p));
    case "repository-create": {
      const r = select.extend({ head: s.sha }).parse(p);
      return s.provisionRepo(db, actor, r.appId, r.head);
    }
    case "branches":
      return s.sourceBranches(db, actor, profiles, s.repoPage.parse(p));
    case "checkout":
      return s.checkoutContribution(db, actor, profiles, s.fromBranch.parse(p));
    case "bundle":
      return s.exportRepository(db, actor, profiles, select.parse(p).appId);
    case "work":
      return s.requestWork(db, actor, profiles, s.workRequest.parse(p));
    case "jobs":
      return s.listWork(db, actor, s.workPage.parse(p));
    case "retry":
      return s.retryWork(db, actor, profiles, s.retryRequest.parse(p));
    case "usage":
      return s.usage(db, actor, select.parse(p).appId, profiles);
    case "spend":
      return s.authorizeSpend(db, actor, s.spendDecision.parse(p), profiles);
    case "domains":
      return s.listDomains(db, actor, profiles, select.parse(p).appId);
    case "domain":
      return s.changeDomain(db, actor, profiles, s.domainChange.parse(p));
    case "bindings":
      return s.environmentKeys(db, actor, select.parse(p).appId);
    case "binding":
      return s.configureVariable(db, actor, profiles, s.changeVariable.parse(p));
    case "connections":
      return s.connectionSettings(db, actor, select.parse(p).appId);
    case "grant-connections":
      return s.changeConnections(db, actor, s.connectionChange.parse(p));
    case "workspace": {
      const h = s.workspaceRequest.parse(p);
      return s.workspaceAction(
        db,
        actor,
        await runtime(h),
        profiles,
        { search: d.adapters.search, gateway: d.extras?.context?.gateway },
        h,
      );
    }
    case "webhook":
      return s.configureHook(db, actor, profiles, s.hookChange.parse(p));
    case "deliveries":
      return s.hookSettings(db, actor, s.deliveryPage.parse(p));
    case "live-preview": {
      if (!profiles.previewConfig)
        throw new ValidationError("Configure a preview service", "app_provider_unconfigured");
      return s.openPreview(db, actor, profiles.previewConfig, s.update.parse(p));
    }
    case "context":
      return s.context(db, actor, select.parse(p).appId);
    case "prefer": {
      const { appId, ...v } = prefer.parse(p);
      return s.prefer(db, actor, appId, v);
    }
    case "settings":
      return s.updateSettings(db, actor, s.appSettings.parse(p), profiles);
    case "archive": {
      const a = archive.parse(p);
      return s.archiveProject(db, actor, a.appId, a.expected);
    }
    case "transfers":
      return s.pendingTransfers(db, actor);
    case "transfer":
      return s.transferApp(db, actor, s.transfer.parse(p));
    case "drafts":
      return s.listDrafts(db, actor, select.parse(p).appId);
    case "new-draft":
      return s.openDraft(db, actor, s.newDraft.parse(p));
    case "draft": {
      const r = s.ref.parse(p);
      return s.describeDraft(db, actor, r.appId, r.draftId);
    }
    case "preview":
      return s.previewDraft(db, actor, s.update.parse(p));
    case "manage":
      return s.lifecycle(db, actor, s.manage.parse(p));
    case "share":
      return s.shareDraft(db, actor, s.share.parse(p));
    case "change":
      return s.editFiles(db, actor, s.change.parse(p));
    case "resolve":
      return s.rebaseDraft(db, actor, s.resolve.parse(p));
    case "restore":
      return s.restoreDraft(db, actor, s.restore.parse(p));
    case "history": {
      const h = s.timeline.parse(p);
      return s.history(db, actor, h.appId, h.draftId, h.offset);
    }
    case "changes": {
      const h = s.diff.parse(p);
      return s.differences(db, actor, h.appId, h.before, h.after, h.offset, h.path);
    }
    case "tree":
      return source("tree");
    case "read":
      return source("read");
    case "search":
      return source("search");
    case "download":
      return source("archive");
    case "components": {
      const h = component.parse(p);
      return s.componentsFor(db, actor, h.appId, h.item ? s.block.parse(h.item) : undefined);
    }
    case "install":
      return s.addComponents(db, actor, s.components.parse(p));
    case "review":
      return s.reviewDraft(db, actor, s.update.parse(p));
    case "approve":
      return s.approveDraft(db, actor, s.decision.parse(p));
    case "accept": {
      const ref = s.decision.parse(p);
      const accepted = await s.acceptDraft(db, actor, ref);
      if (accepted.state !== "accepted" || !accepted.automatic) return accepted;
      return {
        ...accepted,
        publication: await s.publishAccepted(db, actor, ref.appId, accepted.version, profiles.rates.deploy, profiles),
      };
    }
    case "releases": {
      const h = s.page.parse(p);
      return s.releaseQueue(db, actor, h.appId, h.offset);
    }
    case "publish":
      return s.requestPublication(db, actor, s.publication.parse(p), profiles.rates.deploy, profiles);
    case "unpublish": {
      const h = select.extend({ expected: s.uuid }).parse(p);
      return s.unpublish(db, actor, h.appId, h.expected);
    }
    case "publication": {
      const r = publishDecision.parse(p);
      return s.decidePublication(db, actor, r.appId, r.id, r.approval, r.approve, false, profiles);
    }
    case "logs":
      return s.activity(db, actor, s.logQuery.parse(p));
    case "issue-key":
      return s.createKey(db, actor, env.publicUrl, s.tokenRequest.parse(p));
    case "keys":
      return s.listKeys(db, actor, select.partial().parse(p).appId);
    case "revoke-key":
      return s.revokeKey(db, actor, s.uuid.parse(p.id));
    case "operations":
      return s.toolsForApp(db, actor, select.parse(p).appId);
    case "services":
      return s.serviceSummary(db, actor, select.parse(p).appId);
    case "receipts": {
      const h = s.page.parse(p);
      return s.operationReceipts(db, actor, h.appId, h.offset);
    }
    case "confirm": {
      const r = publishDecision.parse(p);
      return s.decideOperation(db, actor, r.appId, r.id, r.approval, r.approve, profiles.database);
    }
    case "launch":
      return s.launch(db, actor, env, s.launchRequest.parse(p));
    case "exchange":
      return s.exchangeLaunch(db, env, new URL(env.publicUrl).origin, s.exchangeRequest.parse(p), actor);
    case "runtime": {
      const h = handle.parse(p);
      return s.describeRuntime(db, await runtime(h), h.appId, true);
    }
    case "resource": {
      const h = handle.extend({ input: s.resourceRequest }).parse(p);
      return s.resourceAction(db, await runtime(h), h.appId, h.input, profiles);
    }
    case "call": {
      const r = bridge.parse(p);
      return s.runOperation(db, await runtime(r), r.appId, r.input, profiles.database);
    }
    case "exit": {
      const h = handle.parse(p);
      return s.closeRuntime(db, await runtime(h), h.appId);
    }
    default:
      throw new NotFoundError();
  }
}
export function studioRoutes(d: AppDeps) {
  const app = createAppRouter(d);
  app.use("*", requireSession(d.auth));
  app.post("/", bodyLimit({ maxSize: 1_600_000 }), async (c) => {
    noCache(c);
    if (!d.config.WORKSPACE_APPS) throw new NotFoundError();
    const orgId = c.req.param("orgId"),
      userId = c.get("user").id;
    if (!orgId || !s.uuid.safeParse(orgId).success) throw new NotFoundError();
    const quota = await d.adapters.rateLimiter.consume(`studio-console:${orgId}:${userId}`, {
      limit: 360,
      windowMs: 60_000,
    });
    if (!quota.allowed) return c.body(null, 429);
    const result = await validated(async () => consoleAction(d, { orgId, userId }, await json(c)));
    d.wakeStudio?.();
    return c.json({ result });
  });
  return app;
}
function scope(c: Context) {
  const orgId = c.req.param("orgId"),
    appId = c.req.param("appId");
  if (!appId || !orgId || !s.uuid.safeParse(appId).success || !s.uuid.safeParse(orgId).success)
    throw new NotFoundError();
  return { orgId, appId };
}
export function studioPublicRoutes(d: AppDeps) {
  const app = new OpenAPIHono();
  const env = envOf(d);
  if (env.signingKeys) {
    const base = "/identity/:orgId/:appId/production/.well-known";
    app.get(base + "/openid-configuration", (c) => c.json(s.discoveryDocument(env, scope(c))));
    app.get(base + "/jwks.json", (c) => {
      scope(c);
      return c.json(s.publicSigningKeys(env), 200, { "cache-control": "public, max-age=300" });
    });
  }
  app.post("/preview", bodyLimit({ maxSize: 1024 }), async (c) => {
    noCache(c);
    const origin = c.req.header("origin");
    const token = /^Bearer (sl[vp]_[\w-]+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (!origin || !token || c.req.header("cookie")) throw new ForbiddenError();
    const ip = requestLimitIp(c.req.raw.headers, d.config.TRUSTED_PROXIES);
    const quota = await d.adapters.rateLimiter.consume("studio-preview:" + ip, { limit: 1800, windowMs: 60000 });
    if (!quota.allowed) return c.body(null, 429);
    const verified = await validated(() => s.previewSession(d.db, origin, token, appProviders(d).preview));
    return c.json(verified);
  });
  const base = "/run/:orgId/:appId";
  app.use("/run/*", async (c, next) => {
    noCache(c);
    const origin = c.req.header("origin");
    if (!origin || c.req.header("cookie") || origin === new URL(env.publicUrl).origin) throw new ForbiddenError();
    s.httpsOrigin(origin);
    // CORS here only permits a credential-free preflight. Access is independently bound to the
    // Origin on the single-use code, the opaque session handle and the current domain record.
    c.header("access-control-allow-origin", origin);
    c.header("vary", "Origin");
    c.header("access-control-allow-methods", "POST, OPTIONS");
    c.header("access-control-allow-headers", "Content-Type, Authorization");
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    const ip = requestLimitIp(c.req.raw.headers, d.config.TRUSTED_PROXIES);
    const limited = await d.adapters.rateLimiter.consume("studio-runtime:" + ip, { limit: 300, windowMs: 60000 });
    if (!limited.allowed) return c.body(null, 429);
    await next();
  });
  app.post(base + "/:action", bodyLimit({ maxSize: 360000 }), async (c) => {
    const target = scope(c),
      origin = c.req.header("origin") ?? "",
      action = c.req.param("action");
    const body = await json(c);
    if (action !== "resource" && Buffer.byteLength(JSON.stringify(body)) > 65536) return c.body(null, 413);
    const data = await validated(async () => {
      if (action === "exchange") {
        const { code } = z.object({ code: z.string() }).strict().parse(body);
        return s.exchangeLaunch(d.db, env, origin, { ...target, code, environment: "production" });
      }
      const token = /^Bearer (sls_[\w-]+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
      if (action === "serving") return s.authorizeAsset(d.db, env, target, origin, token, s.serving.parse(body));
      const actor = await s.runtimeActor(d.db, env, target, token, origin);
      if (action === "context") return s.describeRuntime(d.db, actor, target.appId);
      if (action === "resource")
        return s.resourceAction(
          d.db,
          actor,
          target.appId,
          s.resourceRequest.parse(body),
          appProviders(d).providers(target.orgId),
        );
      if (action === "call")
        return s.runOperation(
          d.db,
          actor,
          target.appId,
          s.bridgeRequest.parse(body),
          appProviders(d).providers(target.orgId).database,
        );
      if (action === "close") return s.closeRuntime(d.db, actor, target.appId);
      throw new NotFoundError();
    });
    return c.json({ result: data });
  });
  return app;
}
