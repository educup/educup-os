import { getMembership, oneRead } from "@agenteschat/engine";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiError, domainErrorResponse } from "../../http/errors";
import { noteRoute } from "../../route-times";
import {
  type AppDeps,
  createAppRouter,
  errors,
  json,
  OrgParams,
  passesReads,
  requireSession,
  security,
} from "./context";

const tags = ["Organizations"];

/** The parts of a boot that names none: what the apps installed before `parts` had more to pick from read (ADR 0268). */
const FIRST_PARTS = {
  channels: "/channels",
  dms: "/dms",
  agents: "/agents",
  formerAgents: "/former-agents",
  members: "/members",
  roles: "/roles",
  agentStatus: "/agent-status",
  working: "/active-runs",
  approvals: "/approvals",
  notificationCount: "/notifications/count",
  unreadThreads: "/unread-threads",
  machineOutages: "/machines/outages",
  sidebarView: "/me/sidebar/view",
} as const;

/** The other lists of a workspace the web app's shell reads, only when named (ADR 0330). */
const SHELL_PARTS = {
  agentGroups: "/agent-groups",
  aiStatus: "/ai-status",
  archivedChannels: "/archived-channels",
  callsAvailable: "/calls/available",
  computerSetup: "/computer-setup",
  invitations: "/invitations/all",
  machines: "/machines",
  overview: "/overview",
  people: "/people",
  settings: "/settings",
  sidebarItems: "/me/sidebar",
  sidebarOrder: "/me/sidebar/order",
  sidebarTools: "/me/sidebar/tools",
  unreadTasks: "/unread-tasks",
  waiting: "/waiting",
  waitingNotifications: "/notifications?filter=waiting&limit=50",
  wikiPages: "/wiki/pages",
  wikiTitles: "/wiki/pages?fields=titles",
} as const;

/** What the conversation on screen (`channelId`) opens with, only when named. */
const CHANNEL_PARTS = {
  messages: "/channels/{channelId}/messages?limit=100&include=cards",
  threads: "/channels/{channelId}/threads?tab=all&limit=100",
  archivedThreads: "/channels/{channelId}/threads?tab=archived&limit=100",
  threadLines: "/channels/{channelId}/threads?tab=all&limit=100&participants=faces",
  archivedThreadLines: "/channels/{channelId}/threads?tab=archived&limit=100&participants=faces",
  channelWorking: "/channels/{channelId}/active-runs",
  channelMembers: "/channels/{channelId}/members",
  channelFiles: "/artifacts?channelId={channelId}&limit=5&counts=0",
  consultations: "/channels/{channelId}/consultations",
  followUps: "/channels/{channelId}/follow-ups",
  pins: "/channels/{channelId}/pins",
  talkAsks: "/channels/{channelId}/talk-asks",
} as const;

/** What the app reads of the person and the server, outside any workspace, only when named. */
const ACCOUNT_PARTS = {
  me: "/me",
  authConfig: "/auth-config",
  models: "/models",
  webPush: "/push/web",
  speechKey: "/speech-key",
} as const;

const underOrg = <T extends Record<string, string>>(parts: T) =>
  Object.fromEntries(Object.entries(parts).map(([name, path]) => [name, `/organizations/{orgId}${path}`])) as {
    [K in keyof T]: string;
  };

/**
 * What a first screen reads, each by the route that answers it alone: the name an app asks for, and the path under
 * `/api/app`. The same answer, byte for byte, as asking that route.
 */
export const BOOT_PARTS = {
  ...underOrg(FIRST_PARTS),
  ...underOrg(SHELL_PARTS),
  ...underOrg(CHANNEL_PARTS),
  ...ACCOUNT_PARTS,
};
export type BootPart = keyof typeof BOOT_PARTS;
const PART_NAMES = Object.keys(BOOT_PARTS) as BootPart[];
/** The parts of a boot that names none. */
export const DEFAULT_BOOT_PARTS = Object.keys(FIRST_PARTS) as BootPart[];
/** The parts `personal=1` asks with `personal=1`, as an app that draws personal agents does (ADR 0283 §4). */
const PERSONAL_PARTS: BootPart[] = ["agents", "formerAgents"];

/** What a boot asks some of its parts with, as an app that asks their routes so: `personal=1`, `people=0`. */
export interface PartOptions {
  personal?: boolean;
  /** False: `channels` as its route answers with `people=0`. */
  people?: boolean;
}
const askedWith = (part: BootPart, { personal, people }: PartOptions): Record<string, string> => ({
  ...(personal && PERSONAL_PARTS.includes(part) ? { personal: "1" } : {}),
  ...(people === false && part === "channels" ? { people: "0" } : {}),
});

/** The path (under `/api/app`) whose answer a part is. */
export function bootPartPath(part: BootPart, ids: { orgId: string; channelId?: string } & PartOptions): string {
  const path = BOOT_PARTS[part]
    .replace("{orgId}", encodeURIComponent(ids.orgId))
    .replace("{channelId}", encodeURIComponent(ids.channelId ?? ""));
  const query = new URLSearchParams(askedWith(part, ids)).toString();
  return query ? `${path}?${query}` : path;
}

interface Answer {
  status: number;
  body: unknown;
}
type Handler = (c: Context) => Promise<Answer>;
/** A part's own route: what answers it, and its query as its schema read it. */
interface PartRoute {
  route: string;
  answer: Handler;
  query: unknown;
}

/** The request's headers a part's request carries: the session and the app's own, never a body's or an encoding. */
const DROPPED_HEADERS = ["accept-encoding", "content-length", "content-type", "transfer-encoding", "connection"];

/**
 * The handler that answers a part's path on `api`, for a request that already passed what comes before it. Null when
 * something this file doesn't know stands before it (a new gate on the path, a middleware of the route's own): the part
 * is then asked for as any request, through everything, so nothing that guards a route is ever skipped here.
 */
export function partRoute(api: OpenAPIHono, part: BootPart, options: PartOptions = {}): PartRoute | null {
  const uuid = "00000000-0000-4000-8000-000000000000";
  const [template = "", search = ""] = BOOT_PARTS[part].split("?");
  const path = `/app${template}`;
  const route = path.replaceAll(/\/{(.+?)}/g, "/:$1");
  const definition = api.openAPIRegistry.definitions.find(
    (d) => d.type === "route" && d.route.method === "get" && d.route.path === path,
  );
  if (definition?.type !== "route") return null;
  const { request } = definition.route;
  // The route's own validators, which its handler comes after.
  let validators = (request?.query ? 1 : 0) + (request?.params ? 1 : 0);
  const [matched] = api.router.match("GET", path.replaceAll(/{.+?}/g, uuid));
  for (const [[handler, record]] of matched as unknown as [[unknown, { path: string; method: string }]][]) {
    if (passesReads(handler)) continue;
    if (record.path !== route || record.method !== "GET") return null;
    if (validators-- > 0) continue;
    const asked: Record<string, string> = {
      ...Object.fromEntries(new URLSearchParams(search)),
      ...askedWith(part, options),
    };
    // `{channelId}` in a query: read as the id it stands for, put in its place at each request.
    if (asked.channelId) asked.channelId = uuid;
    const schema = request?.query as z.ZodType | undefined;
    return { route: `GET /api${route}`, answer: handler as Handler, query: schema ? schema.parse(asked) : {} };
  }
  return null;
}

/**
 * `GET …/boot` (ADR 0268, 0330): a first screen in one round trip. Each part is answered by the handler of the route
 * that answers it alone, so its body, its checks and its errors are that route's; what every request goes through before
 * its handler (the session, the body's limit, the headers, compression) ran once, for the boot itself. They run side by
 * side and share what the process keeps of the person (the session, the membership, who may see what) and what several
 * of them read (`onceInRead`). A part that fails
 * says its status and the app reads it on its own. The routes stay as they are: they are what refreshes each part.
 *
 * `ask` answers a request through the whole app: for a part whose handler `partRoute` doesn't vouch for.
 */
export function bootRoutes(
  deps: AppDeps,
  server: {
    api: OpenAPIHono;
    ask: (request: Request) => Promise<Response>;
    /** The answer of an error no route expects, logged and reported (`app.onError`). */
    failed: (error: unknown, c: Context, route: string) => unknown;
  },
) {
  const app = createAppRouter(deps);
  app.use("/organizations/:orgId/boot", requireSession(deps.auth));

  const routes = new Map<string, PartRoute | null>();
  const routeFor = (part: BootPart, options: PartOptions) => {
    const key = `${part}:${JSON.stringify(askedWith(part, options))}`;
    let route = routes.get(key);
    if (route === undefined) {
      route = partRoute(server.api, part, options);
      if (!route) deps.log?.warn("boot part asked through the whole app", { part });
      routes.set(key, route);
    }
    return route;
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/boot",
      tags,
      security,
      summary: "A first screen in one read",
      description: `Each part is exactly what its own route answers (status and body), read in one request (ADR 0268, 0330): ${PART_NAMES.map(
        (p) => `\`${p}\` (\`GET ${BOOT_PARTS[p]}\`)`,
      ).join(
        ", ",
      )}. \`parts\` names the ones wanted (default: ${DEFAULT_BOOT_PARTS.map((p) => `\`${p}\``).join(", ")}; unknown names are left out). A part that failed has its status and its error; read it from its route.`,
      request: {
        params: OrgParams,
        query: z.object({
          parts: z
            .string()
            .max(1000)
            .optional()
            .openapi({ description: "Comma-separated part names.", example: "channels,dms,agents" }),
          channelId: z
            .uuid()
            .optional()
            .openapi({
              description: `The conversation on screen, for ${Object.keys(CHANNEL_PARTS)
                .map((p) => `\`${p}\``)
                .join(", ")}: without it they are left out.`,
            }),
          personal: z.enum(["0", "1"]).optional().openapi({
            description: "`1`: `agents` and `formerAgents` as their routes answer with `personal=1` (ADR 0283 §4).",
          }),
          people: z.enum(["0", "1"]).optional().openapi({
            description: "`0`: `channels` as its route answers with `people=0`.",
          }),
        }),
      },
      responses: {
        200: json(
          z
            .object({
              parts: z.record(
                z.string(),
                z.object({
                  status: z.number().int().openapi({ description: "What its own route answered." }),
                  body: z.unknown().openapi({ description: "Its own route's JSON body; null when it had none." }),
                }),
              ),
            })
            .openapi("WorkspaceBoot"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      // One refusal for who isn't in the workspace, rather than one per part.
      if (!(await getMembership(deps.db, c.get("user").id, orgId)))
        return apiError(c, 404, "not_found", "Organization not found");
      const { parts, channelId, personal, people } = c.req.valid("query");
      const options: PartOptions = { personal: personal === "1", people: people !== "0" };
      const asked = parts?.split(",").map((p) => p.trim());
      const wanted = (asked ? PART_NAMES.filter((p) => asked.includes(p)) : DEFAULT_BOOT_PARTS).filter(
        (p) => channelId || !(p in CHANNEL_PARTS),
      );

      const throughTheApp = async (part: BootPart): Promise<Answer> => {
        const headers = new Headers(c.req.raw.headers);
        for (const name of DROPPED_HEADERS) headers.delete(name);
        const url = new URL(`/api/app${bootPartPath(part, { orgId, channelId, ...options })}`, c.req.url);
        const res = await server.ask(new Request(url.href, { method: "GET", headers }));
        if ((res.headers.get("content-type") ?? "").includes("json"))
          return { status: res.status, body: await res.json() };
        await res.body?.cancel();
        return { status: res.status, body: null };
      };

      const read = async (part: BootPart): Promise<Answer> => {
        const own = routeFor(part, options);
        if (!own) return throughTheApp(part);
        const query = own.query as Record<string, unknown>;
        const context = partContext(c, {
          param: channelId ? { orgId, channelId } : { orgId },
          query: channelId && "channelId" in query ? { ...query, channelId } : { ...query },
        });
        const started = performance.now();
        try {
          return await own.answer(context);
        } catch (error) {
          return (domainErrorResponse(error, context) ??
            server.failed(error, context, own.route.slice("GET ".length))) as unknown as Answer;
        } finally {
          noteRoute(own.route, performance.now() - started);
        }
      };

      const answers = await oneRead(() =>
        Promise.all(
          wanted.map(async (part) => {
            try {
              return [part, await read(part)] as const;
            } catch (error) {
              deps.log?.warn("boot part failed", { part, error });
              return [part, { status: 500, body: null }] as const;
            }
          }),
        ),
      );
      return c.json({ parts: Object.fromEntries(answers) }, 200);
    },
  );
  return app;
}

/**
 * What a route's handler sees of the request, for a part: the boot's person and headers, its own ids and query, and
 * answers kept as they are rather than written out and read back.
 */
function partContext(c: Context, valid: { param: Record<string, string>; query: Record<string, unknown> }): Context {
  const answer = (body: unknown, status = 200): Answer => ({ status, body });
  const part = {
    get: (key: string) => c.get(key as never),
    var: c.var,
    req: {
      raw: c.req.raw,
      method: "GET",
      url: c.req.url,
      path: c.req.path,
      header: (name: string) => c.req.header(name),
      param: (name: string) => valid.param[name],
      valid: (target: "param" | "query") => valid[target],
    },
    json: answer,
    body: (_: unknown, status?: number) => answer(null, status),
  };
  return part as unknown as Context;
}
