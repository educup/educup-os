import { configuration as config } from "@agenteschat/engine";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { customDepsOf } from "./connectors-custom";
import { type AppDeps, type AppEnv, createAppRouter, requireSession } from "./context";

function storage(deps: AppDeps): config.ConfigDeps {
  const blobs = deps.extras?.artifacts?.blobs;
  if (!blobs) throw new config.ConfigError("storage_required", "Configure storage to use Configuration sources.", 503);
  return {
    db: deps.db,
    blobs,
    hub: deps.extras?.sandbox?.machines?.hub,
    observe: (counts) => deps.log?.info("configuration counts", counts),
  };
}
async function input(c: Context): Promise<unknown> {
  if (!c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase().endsWith("/json"))
    throw new config.ConfigError("invalid_request", "Send a JSON request.", 400);
  try {
    return await c.req.json();
  } catch {
    throw new config.ConfigError("invalid_request", "Send valid JSON.", 400);
  }
}
const noCache = (c: Context) => c.header("Cache-Control", "private, no-store");
export function configurationAdmin(deps: AppDeps, versioned = false) {
  const app = createAppRouter(deps);
  app.use("*", requireSession(deps.auth));
  app.use("*", async (c, next) => {
    noCache(c);
    await next();
  });
  function person(c: Context<AppEnv>) {
    const orgId = versioned ? c.req.header("X-Organization-Id") : c.req.param("orgId");
    if (!orgId || !z.uuid().safeParse(orgId).success) throw config.unavailable();
    return { orgId, userId: c.get("user").id };
  }
  const authorizedConfigurationSource = (c: Context<AppEnv>) =>
    config.managedConfigurationSource(deps.db, person(c), c.req.param("id") ?? "", false, true);
  const services = () => storage(deps);
  app.get("/", async (c) => c.json(await config.listConfigurationSources(services(), person(c))));
  app.post("/", async (c) =>
    c.json(await config.createConfigurationSource(services(), person(c), await input(c)), 201),
  );
  app.get("/:id", async (c) => c.json(await config.sourceStatus(services(), await authorizedConfigurationSource(c))));
  app.get("/:id/status", async (c) =>
    c.json(await config.sourceStatus(services(), await authorizedConfigurationSource(c))),
  );
  app.patch("/:id", async (c) =>
    c.json(await config.updateConfigurationSource(services(), person(c), c.req.param("id"), await input(c))),
  );
  app.get("/:id/disconnect", async (c) =>
    c.json(await config.disconnectPreview(services(), person(c), c.req.param("id"))),
  );
  app.delete("/:id", async (c) =>
    c.json(await config.disconnectConfiguration(services(), person(c), c.req.param("id"), await input(c))),
  );
  app.post("/:id/credentials", async (c) =>
    c.json(await config.issueConfigurationToken(services(), person(c), c.req.param("id"), await input(c)), 201),
  );
  app.delete("/:id/credentials", async (c) =>
    c.json(await config.issueConfigurationToken(services(), person(c), c.req.param("id"), null)),
  );
  app.get("/:id/history", async (c) =>
    c.json(await config.sourceHistory(services(), await authorizedConfigurationSource(c), c.req.query())),
  );
  app.get("/:id/resources", async (c) =>
    c.json(await config.sourceCatalog(services(), await authorizedConfigurationSource(c), c.req.query())),
  );
  app.get("/:id/resources/:resource", async (c) =>
    c.json(await config.sourceItem(services(), await authorizedConfigurationSource(c), c.req.param("resource"))),
  );
  app.get("/:id/plans/:plan", async (c) =>
    c.json(
      await config.inspectPlan(services(), person(c), c.req.param("id"), c.req.param("plan"), c.req.query("resource")),
    ),
  );
  app.delete("/:id/plans/:plan", async (c) =>
    c.json(await config.declinePlan(services(), person(c), c.req.param("id"), c.req.param("plan"))),
  );
  app.post("/:id/review", async (c) =>
    c.json(await config.reviewConfiguration(services(), person(c), c.req.param("id"), await input(c))),
  );
  app.post("/:id/copy", async (c) =>
    c.json(await config.copyConfiguration(services(), person(c), c.req.param("id"), await input(c)), 201),
  );
  app.get("/:id/agents", async (c) =>
    c.json(await config.configurationAgents(services(), person(c), c.req.param("id"))),
  );
  app.put("/:id/copy", async (c) =>
    c.json(await config.editConfigurationCopy(services(), person(c), c.req.param("id"), await input(c))),
  );
  app.get("/:id/agents/:agentId", async (c) =>
    c.json(await config.getConfigurationBinding(services(), person(c), c.req.param("id"), c.req.param("agentId"))),
  );
  app.put("/:id/agents/:agentId", async (c) =>
    c.json(
      await config.setConfigurationBinding(
        services(),
        person(c),
        c.req.param("id"),
        c.req.param("agentId"),
        await input(c),
      ),
    ),
  );
  app.post("/:id/agents/:agentId/discover/:resourceId", async (c) =>
    c.json(
      await config.discoverConfigurationTools(
        services(),
        person(c),
        c.req.param("id"),
        c.req.param("agentId"),
        c.req.param("resourceId"),
      ),
    ),
  );
  app.post("/:id/connect", async (c) =>
    c.json(
      await config.connectConfiguration(services(), customDepsOf(deps), person(c), c.req.param("id"), await input(c)),
    ),
  );
  app.post("/:id/rollback", async (c) =>
    c.json(await config.rollbackConfiguration(services(), person(c), c.req.param("id"), await input(c))),
  );
  return app;
}

/** An explicit bearer on this prefix can only enter the publisher API. In particular, adding a
 * browser cookie cannot upgrade a publisher request to review, disconnect or token rotation. */
export function configurationV1(deps: AppDeps) {
  const app = new OpenAPIHono();
  const services = () => storage(deps);
  function publisher(c: Context) {
    const auth = c.req.header("Authorization")?.match(/^Bearer (ecs_[a-zA-Z0-9_-]+)$/i);
    if (!auth?.[1]) throw config.unauthorized();
    return { token: auth[1] };
  }
  app.use("*", async (c, next) => {
    noCache(c);
    const start = Date.now();
    await next();
    if (c.req.method === "POST")
      deps.log?.info("configuration sync", {
        operation: ["plan", "uploads", "apply"].find((op) => c.req.path.endsWith("/" + op)) ?? "management",
        status: c.res.status,
        elapsedMs: Date.now() - start,
      });
  });
  app.post("/:id/plan", async (c) =>
    c.json(await config.planConfiguration(services(), c.req.param("id"), publisher(c), await input(c))),
  );
  app.post("/:id/uploads", async (c) =>
    c.json(await config.stageConfiguration(services(), c.req.param("id"), publisher(c), await input(c))),
  );
  app.post("/:id/apply", async (c) =>
    c.json(
      await config.applyConfiguration(
        services(),
        c.req.param("id"),
        publisher(c),
        await input(c),
        c.req.header("Idempotency-Key"),
      ),
    ),
  );
  app.use("*", async (c, next) => {
    if (c.req.header("Authorization") === undefined) return next();
    const auth = publisher(c);
    const path = c.req.path.match(
      /^\/api\/v1\/configuration-sources\/([a-f0-9-]+)(?:\/(resources|history|status)(?:\/([a-f0-9-]+))?)?$/i,
    );
    if (c.req.method !== "GET" || !path?.[1] || (path[3] && path[2] !== "resources")) throw config.denied();
    return c.json(await config.publisherRead(services(), path[1], auth, path[2] ?? "status", c.req.query(), path[3]));
  });
  app.route("/", configurationAdmin(deps, true));
  return app;
}
