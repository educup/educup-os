import { ForbiddenError, NotFoundError, studio as s, ValidationError } from "@agenteschat/engine";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../../http/client-ip";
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
  const source = (type: "tree" | "read" | "search" | "archive") =>
    s.inspectSource(db, actor, s.readSource.parse(p), type);
  const runtime = (h: z.infer<typeof handle>) =>
    s.runtimeActor(db, env, { orgId: actor.orgId, appId: h.appId }, h.token, new URL(env.publicUrl).origin, actor);
  switch (action) {
    case "catalog":
      return s.catalog(db, actor, s.catalogQuery.parse(p));
    case "policy":
      return s.savePolicy(db, actor, s.catalogPolicy.parse(p));
    case "plan":
      return s.proposal(db, actor, s.project.parse(p));
    case "create":
      return s.createProject(db, actor, s.project.parse(p));
    case "context":
      return s.context(db, actor, select.parse(p).appId);
    case "prefer": {
      const { appId, ...v } = prefer.parse(p);
      return s.prefer(db, actor, appId, v);
    }
    case "settings":
      return s.updateSettings(db, actor, s.appSettings.parse(p));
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
    case "accept":
      return s.acceptDraft(db, actor, s.decision.parse(p));
    case "releases": {
      const h = s.page.parse(p);
      return s.releaseQueue(db, actor, h.appId, h.offset);
    }
    case "publish":
      return s.requestPublication(db, actor, s.publication.parse(p));
    case "publication": {
      const r = publishDecision.parse(p);
      return s.decidePublication(db, actor, r.appId, r.id, r.approval, r.approve);
    }
    case "logs":
      return s.activity(db, actor, s.logQuery.parse(p));
    case "issue-key":
      return s.createKey(db, actor, env.publicUrl, s.tokenRequest.parse(p));
    case "keys":
      return s.listKeys(db, actor, select.partial().parse(p).appId);
    case "revoke-key":
      return s.revokeKey(db, actor, s.uuid.parse(p.id));
    case "receipts": {
      const h = s.page.parse(p);
      return s.operationReceipts(db, actor, h.appId, h.offset);
    }
    case "confirm": {
      const r = publishDecision.parse(p);
      return s.decideOperation(db, actor, r.appId, r.id, r.approval, r.approve);
    }
    case "launch":
      return s.launch(db, actor, env, s.launchRequest.parse(p));
    case "exchange":
      return s.exchangeLaunch(db, env, new URL(env.publicUrl).origin, s.exchangeRequest.parse(p), actor);
    case "runtime": {
      const h = handle.parse(p);
      return s.describeRuntime(db, await runtime(h), h.appId, true);
    }
    case "call": {
      const r = bridge.parse(p);
      return s.runOperation(db, await runtime(r), r.appId, r.input);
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
    d.wakeWorkers?.();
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
  app.post(base + "/:action", bodyLimit({ maxSize: 65536 }), async (c) => {
    const target = scope(c),
      origin = c.req.header("origin") ?? "",
      action = c.req.param("action");
    const body = await json(c);
    const data = await validated(async () => {
      if (action === "exchange") {
        const { code } = z.object({ code: z.string() }).strict().parse(body);
        return s.exchangeLaunch(d.db, env, origin, { ...target, code, environment: "production" });
      }
      const token = /^Bearer (sls_[\w-]+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
      if (action === "serving") return s.authorizeAsset(d.db, env, target, origin, token, s.serving.parse(body));
      const actor = await s.runtimeActor(d.db, env, target, token, origin);
      if (action === "context") return s.describeRuntime(d.db, actor, target.appId);
      if (action === "call") return s.runOperation(d.db, actor, target.appId, s.bridgeRequest.parse(body));
      if (action === "close") return s.closeRuntime(d.db, actor, target.appId);
      throw new NotFoundError();
    });
    return c.json({ result: data });
  });
  return app;
}
