import { mcpCallerIdentity } from "@agenteschat/config";
import { supportDesk as desk, ValidationError } from "@agenteschat/engine";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { type AppDeps, type AppEnv, createAppRouter, requireSession, routineConnectorDeps } from "./context";

function services(deps: AppDeps): desk.SupportDeps {
  return {
    ...routineConnectorDeps(deps),
    pubsub: deps.adapters.pubsub,
    artifacts: deps.extras?.artifacts,
    gateway: deps.extras?.context?.gateway,
    panelConnect: deps.extras?.mcpConnect,
    callerIdentity: mcpCallerIdentity(deps.config),
    clientId: deps.config.SUPPORT_INTERCOM_CLIENT_ID,
    clientSecret: deps.config.SUPPORT_INTERCOM_CLIENT_SECRET,
  };
}
function noCache(c: Context) {
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
}
export function supportEvents(deps: AppDeps) {
  const app = new OpenAPIHono();
  app.post("/:connectionId", async (c) => {
    noCache(c);
    if (Number(c.req.header("content-length")) > 2097152) return c.json({ accepted: false }, 413);
    const raw = new Uint8Array(await c.req.arrayBuffer());
    const result = await desk.acceptIntercom(
      services(deps),
      c.req.param("connectionId"),
      c.req.header("x-hub-signature") ?? "",
      raw,
    );
    return c.json(result, 200);
  });
  return app;
}
export function supportCallback(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("*", requireSession(deps.auth));
  app.get("/callback", async (c) => {
    noCache(c);
    const code = c.req.query("code"),
      state = c.req.query("state");
    if (!code || !state || code.length > 8192 || state.length > 256) throw desk.missing();
    await desk.finishOAuth(services(deps), c.get("user").id, state, code);
    return c.html(
      "<!doctype html><html lang='en'><meta name='viewport' content='width=device-width, initial-scale=1'><title>Intercom</title><p>Connected. Return to Support to review your permissions.</p><p lang='es'>Conexión lista. Vuelve a Soporte para revisar tus permisos.</p></html>",
    );
  });
  return app;
}
type C = Context<AppEnv>;
const token = z.string().min(1).max(128);
const selected = z.object({ externalId: desk.selection.shape.externalId, version: z.coerce.number().positive().int() });
const item = (c: C) => ({ ...actor(c), ...desk.parse(selected, c.req.query()) });
const member = (c: C) => ({ orgId: desk.parse(z.uuid(), c.req.param("orgId")), userId: c.get("user").id });
const actor = (c: C) => ({ ...member(c), connectionId: desk.parse(z.uuid(), c.req.param("connectionId")) });
async function input(c: Context) {
  if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new ValidationError("Send a JSON request.");
  try {
    return (await c.req.json()) as unknown;
  } catch {
    throw new ValidationError("Send valid JSON.");
  }
}
export function supportDeskRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  const api = services(deps);
  app.use("*", requireSession(deps.auth));
  app.use("*", async (c, next) => {
    noCache(c);
    await next();
    if (c.error instanceof desk.ProviderError) {
      c.res = c.json(
        {
          error: {
            code: c.error.code,
            message: "Intercom could not complete this request.",
            retryAfterMs: c.error.after,
          },
        },
        c.error.status === 429 ? 429 : 502,
      );
    }
  });
  app.get("/", async (c) =>
    c.json({
      ...(await desk.listAccounts(api, member(c))),
      privateInstall:
        !!deps.config.SUPPORT_INTERCOM_PRIVATE_TOKEN && member(c).orgId === deps.config.SUPPORT_INTERCOM_WORKSPACE,
    }),
  );
  app.post("/oauth", async (c) => c.json(await desk.startOAuth(api, member(c), await input(c))));
  app.post("/private", async (c) => {
    const org = member(c);
    if (!deps.config.SUPPORT_INTERCOM_PRIVATE_TOKEN || org.orgId !== deps.config.SUPPORT_INTERCOM_WORKSPACE)
      throw desk.missing();
    const data = desk.parse(z.strictObject({ region: desk.region, connectionId: z.uuid().optional() }), await input(c));
    return c.json(
      await desk.configureAccount(api, org, {
        ...data,
        token: deps.config.SUPPORT_INTERCOM_PRIVATE_TOKEN,
        webhookSecret: deps.config.SUPPORT_INTERCOM_CLIENT_SECRET,
      }),
    );
  });
  app.post("/preview", async (c) => c.json(await desk.previewPolicy(api, member(c), await input(c))));
  app.post("/apply", async (c) =>
    c.json(await desk.applyPolicy(api, member(c), desk.parse(z.strictObject({ token }), await input(c)).token)),
  );
  app.post("/:connectionId/remove", async (c) =>
    c.json(
      await desk.removeAccount(
        api,
        actor(c),
        desk.parse(z.strictObject({ revision: z.number().int().positive() }), await input(c)).revision,
      ),
    ),
  );
  app.post("/:connectionId/disconnect", async (c) => c.json(await desk.disconnectPersonal(api, actor(c))));
  app.get("/:connectionId/health", async (c) => c.json(await desk.health(api, actor(c))));
  app.post("/:connectionId/recover", async (c) =>
    c.json(
      await desk.recover(
        api,
        actor(c),
        desk.parse(z.strictObject({ eventId: z.string().max(240).optional() }), await input(c)).eventId,
      ),
    ),
  );
  app.post("/:connectionId/queue", async (c) => c.json(await desk.searchQueue(api, actor(c), await input(c))));
  app.post("/:connectionId/archive", async (c) =>
    c.json(await desk.archive(api, actor(c), await input(c), c.req.raw.signal)),
  );
  app.get("/:connectionId/handling", async (c) => c.json(await desk.caseHandling(api, item(c), c.req.raw.signal)));
  app.get("/:connectionId/side-threads", async (c) =>
    c.json(await desk.sideThreads(api, item(c), Number(c.req.query("page") ?? 1), c.req.raw.signal)),
  );
  app.post("/:connectionId/export", async (c) =>
    c.json(await desk.exportHistory(api, item(c), await input(c), c.req.raw.signal)),
  );
  app.get("/:connectionId/service", async (c) => c.json(await desk.teamService(api, actor(c))));
  app.post("/:connectionId/availability", async (c) =>
    c.json(await desk.setAvailability(api, actor(c), await input(c))),
  );
  app.post("/:connectionId/owner", async (c) => c.json(await desk.assignOwner(api, item(c), await input(c))));
  app.post("/:connectionId/people", async (c) => c.json(await desk.findPeople(api, actor(c), await input(c))));
  app.get("/:connectionId/facets", async (c) =>
    c.json(await desk.facets(api, actor(c), c.req.query("kind") === "ticket")),
  );
  app.get("/:connectionId/team-metrics", async (c) =>
    c.json(await desk.liveTeamMetrics(api, actor(c), c.req.query("team"), c.req.raw.signal)),
  );
  app.get("/:connectionId/reports", async (c) =>
    c.json(await desk.serviceReport(api, actor(c), Number(c.req.query("days") ?? 30))),
  );
  app.get("/:connectionId/workload", async (c) => c.json(await desk.workload(api, actor(c))));
  app.get("/:connectionId/preferences", async (c) => c.json(await desk.preferenceList(api, actor(c))));
  app.post("/:connectionId/preferences", async (c) => c.json(await desk.savePreference(api, actor(c), await input(c))));
  app.get("/:connectionId/current", async (c) =>
    c.json(
      await desk.currentCase(api, actor(c), desk.parse(desk.selection.shape.externalId, c.req.query("externalId"))),
    ),
  );
  app.get("/:connectionId/detail", async (c) =>
    c.json(await desk.readDetail(api, item(c), Number(c.req.query("page") ?? 1), c.req.raw.signal)),
  );
  app.get("/:connectionId/activity", async (c) => c.json(await desk.readActivity(api, item(c), c.req.raw.signal)));
  app.get("/:connectionId/contact", async (c) =>
    c.json(
      await desk.contactDetails(
        api,
        item(c),
        desk.parse(token, c.req.query("contact")),
        c.req.raw.signal,
        c.req.query("summary") === "1",
      ),
    ),
  );
  app.get("/:connectionId/profile-activity", async (c) =>
    c.json(await desk.profileActivity(api, item(c), c.req.query(), c.req.raw.signal)),
  );
  app.get("/:connectionId/resources", async (c) =>
    c.json(
      await desk.resources(
        api,
        item(c),
        desk.parse(z.enum(["articles", "macros", "tags", "types", "attributes", "companies"]), c.req.query("source")),
        c.req.query("query") ?? "",
        c.req.raw.signal,
        c.req.query("after"),
      ),
    ),
  );
  app.get("/:connectionId/interfaces", async (c) =>
    c.json(
      await desk.panelCatalog(
        api,
        actor(c),
        desk.parse(z.uuid().optional(), c.req.query("connectorId")),
        c.req.raw.signal,
      ),
    ),
  );
  app.post("/:connectionId/interfaces", async (c) =>
    c.json(await desk.configurePanels(api, actor(c), await input(c), c.req.raw.signal)),
  );
  app.get("/:connectionId/links", async (c) => c.json(await desk.workLinks(api, item(c))));
  app.post("/:connectionId/links/review", async (c) =>
    c.json(await desk.reviewEscalation(api, item(c), await input(c))),
  );
  app.post("/:connectionId/links/apply", async (c) => c.json(await desk.escalate(api, item(c), await input(c))));
  app.post("/:connectionId/assistant", async (c) => {
    const s = item(c);
    if (
      !(
        await deps.adapters.rateLimiter.consume("support-assist:" + s.orgId + ":" + s.userId, {
          limit: 30,
          windowMs: 60000,
        })
      ).allowed
    )
      return c.json({ error: { code: "rate_limit", message: "Try again later." } }, 429);
    return c.json(await desk.assist(api, s, await input(c), c.req.raw.signal));
  });
  app.get("/:connectionId/panels", async (c) => c.json(await desk.casePanels(api, item(c))));
  app.get("/:connectionId/panels/open", async (c) => {
    const q = desk.parse(
      z.object({
        panelId: z.uuid(),
        revision: z.coerce.number().int().positive(),
        tool: z.string().min(1).max(128).optional(),
      }),
      c.req.query(),
    );
    return c.json(await desk.readPanel(api, item(c), q.panelId, q.revision, q.tool, c.req.raw.signal));
  });
  app.get("/:connectionId/panels/activity", async (c) => c.json(await desk.panelActivity(api, item(c))));
  app.get("/:connectionId/panels/inspect", async (c) =>
    c.json(await desk.inspectDecision(api, item(c), desk.parse(z.uuid(), c.req.query("id")), c.req.raw.signal)),
  );
  app.post("/:connectionId/panels/review", async (c) =>
    c.json(await desk.reviewPanel(api, item(c), await input(c), c.req.raw.signal)),
  );
  app.post("/:connectionId/panels/decision", async (c) =>
    c.json(await desk.decidePanel(api, item(c), await input(c), c.req.raw.signal)),
  );
  app.post("/:connectionId/read", async (c) => c.json(await desk.markRead(api, item(c))));
  app.get("/:connectionId/work", async (c) =>
    c.json(await desk.localWork(api, item(c), desk.parse(z.iso.datetime().optional(), c.req.query("before")))),
  );
  app.post("/:connectionId/work", async (c) => c.json(await desk.updateWork(api, item(c), await input(c))));
  app.post("/:connectionId/review", async (c) => c.json(await desk.reviewOperation(api, actor(c), await input(c))));
  app.post("/:connectionId/execute", async (c) => {
    const data = desk.parse(z.strictObject({ confirmation: token, request: z.unknown() }), await input(c));
    return c.json(await desk.executeOperation(api, actor(c), data.request, data.confirmation));
  });
  app.get("/:connectionId/history", async (c) => c.json(await desk.operationHistory(api, item(c))));
  app.post("/:connectionId/reconcile", async (c) => {
    const data = desk.parse(z.strictObject({ id: z.uuid(), confirmed: z.boolean() }), await input(c));
    return c.json(await desk.reconcileOperation(api, item(c), data.id, data.confirmed));
  });
  return app;
}
