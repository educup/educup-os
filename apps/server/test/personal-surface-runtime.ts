import { COMPOSED_HANDLER } from "hono/utils/constants";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { createSurfaceApp } from "../src/surface/app";
import { createVoiceBridgeApp } from "../src/voice-bridge/app";
import { connectApp, mcp } from "./ai-apps";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

interface MountedRoute {
  method: string;
  path: string;
  handler: RouteHandler;
}

type RouteHandler = ((...args: never[]) => unknown) & { [COMPOSED_HANDLER]?: RouteHandler };

function originalHandler(handler: RouteHandler): RouteHandler {
  return handler[COMPOSED_HANDLER] ? originalHandler(handler[COMPOSED_HANDLER]) : handler;
}

export interface RegisteredSurface {
  surface: "route" | "mcp" | "background-delivery" | "websocket-upgrade";
  entry: string;
  handler?: string;
}

const canonicalPath = (path: string) => path.replace(/:([A-Za-z_][\w-]*)(?![\w-])/g, "{$1}");

function mountedRoutes(routes: readonly MountedRoute[], listener = ""): RegisteredSurface[] {
  return routes.map((route) => ({
    surface: "route",
    entry: `${listener}${route.method} ${canonicalPath(route.path)}`,
    // Hono stores validation middleware and the terminal handler under the same URL.
    handler: originalHandler(route.handler).toString(),
  }));
}

async function registeredTools(t: TestServer, bearer: string, principal: string): Promise<RegisteredSurface[]> {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const response =
    principal === "draft"
      ? await t.app.request("/mcp/apps", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
          body: JSON.stringify(body),
        })
      : await mcp(t, bearer, body);
  const payload = (await response.json()) as { result?: { tools: { name: string }[]; nextCursor?: string } };
  if (!response.ok || !payload.result || payload.result.nextCursor)
    throw new Error(`Could not inventory every MCP tool for ${principal}: ${response.status}`);
  return payload.result.tools.map(({ name }) => ({ surface: "mcp", entry: `${principal}.${name}` }));
}

/** Instantiate the server and ask its routers and MCP endpoint what they actually registered. */
export async function registeredPersonalSurfaces(): Promise<RegisteredSurface[]> {
  const t = await createTestServer({
    env: { WORKSPACE_APPS: "true", WORKSPACE_APPS_ISSUER_KEYS: "for-route-discovery-only" },
  });
  try {
    const operator = createOperatorApp(
      { db: t.db, config: t.config, version: "test", log: t.services.log ?? createLogger("error") },
      "operator-inventory",
    );
    const bridge = createSurfaceApp(t.services, [], "test");
    // The voice service's way back in (ADR 0298), served by the operator listener behind its own token: its routes
    // only, never called here.
    const voice = createVoiceBridgeApp({} as never, "voice-inventory", "test");
    const routes = [
      ...mountedRoutes(t.app.routes),
      ...mountedRoutes(operator.routes, "operator "),
      ...mountedRoutes(bridge.routes, "surface "),
      ...mountedRoutes(voice.routes, "voice "),
    ];
    const b = browser(t);
    await signUp(b, "inventory@example.test");
    const { orgId, channelId, agentId } = await seedOrg(b);
    const person = await connectApp(t, b, orgId, {
      name: "Privacy inventory",
      scope: "read write manage",
      access: "manage",
    });
    const org = `/api/app/organizations/${orgId}`;
    const integration = await b(`${org}/integration-apps`, {
      json: { name: "Inventory integration", color: "teal", channels: [{ channelId, canPost: true }] },
    });
    if (!integration.ok) throw new Error(`Inventory integration: ${integration.status}`);
    const { token } = (await integration.json()) as { token: string };
    const projectId = crypto.randomUUID();
    const projects = `${org}/apps/projects`;
    const created = await b(projects, {
      json: { action: "create", projectId, name: "Static page", template: "blank" },
    });
    if (!created.ok) throw new Error(`Inventory project: ${created.status}`);
    const issued = await b(projects, { json: { action: "issue", projectId } });
    if (!issued.ok) throw new Error(`Inventory draft: ${issued.status}`);
    const draft = (await issued.json()) as { token: string };
    const toolLists = [
      registeredTools(t, draft.token, "draft"),
      registeredTools(t, person.access, "person"),
      registeredTools(t, token, "integration"),
    ];
    // Upstream's feature branch does not include external agents. Exercise their registry wherever mounted.
    if (routes.some((route) => route.entry === "POST /api/app/organizations/{orgId}/external-agents")) {
      const external = await b(`${org}/external-agents`, {
        json: { name: "Inventory external", handle: "inventory-external" },
      });
      if (!external.ok) throw new Error(`Inventory external agent: ${external.status}`);
      const { token, externalAgent } = (await external.json()) as {
        token: string;
        externalAgent: { agent: { id: string } };
      };
      // The optional registry is visible on an explicitly configured external agent. Its empty
      // binding enables discovery without making any resource available to this provider.
      const configPath = org + "/configuration-sources";
      const source = await b(configPath, { json: { name: "Inventory configuration", scope: "workspace" } });
      if (!source.ok) throw new Error("Inventory source: " + source.status);
      const { id } = (await source.json()) as { id: string };
      const binding = await b(configPath + "/" + id + "/agents/" + externalAgent.agent.id, {
        method: "PUT",
        json: { baseRevision: 0, preferences: {} },
      });
      if (!binding.ok) throw new Error("Inventory agent: " + binding.status);
      // The three consultation tools appear only with an outgoing contact (ADR 0370).
      const policy = await b(`${org}/external-agents/${externalAgent.agent.id}/consultations`, {
        method: "PUT",
        json: { revision: null, canAsk: [agentId], canBeAskedBy: [] },
      });
      if (!policy.ok) throw new Error(`Inventory consultations: ${policy.status}`);
      toolLists.push(registeredTools(t, token, "external-agent"));
    }

    const jobs: RegisteredSurface[] = Object.entries(t.engine.handlers).map(([name, handler]) => ({
      surface: "background-delivery",
      entry: name,
      handler: handler.toString(),
    }));
    const upgrade: RegisteredSurface = {
      surface: "websocket-upgrade",
      entry: "Bun realtime.fetch",
      handler: t.realtime.fetch.toString(),
    };
    return [...routes, ...(await Promise.all(toolLists)).flat(), ...jobs, upgrade];
  } finally {
    await t.close();
  }
}

if (import.meta.main) {
  await Bun.write(Bun.stdout, `${JSON.stringify(await registeredPersonalSurfaces())}\n`);
  // Under `bun test` the databases of the test helpers stay open for the next one (`pglite.ts`): nothing comes after.
  process.exit(0);
}
