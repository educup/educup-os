import { afterAll, beforeAll, expect, test } from "bun:test";
import { rowsOf, sql } from "@agenteschat/db";
import { fullWorkspace } from "./full-workspace";
import { createTestServer, type TestServer } from "./harness";

/**
 * Every PATCH and PUT of the app's API, and a workspace's POSTs, read from its own OpenAPI, called with what its schema lets through and says
 * little: nothing, a field nobody knows, and each field alone with the plainest values of its type. An answer may
 * refuse; a 500 is a fault. A new route is covered by itself.
 */

type Json = Record<string, unknown>;
type Route = { method: "patch" | "put" | "post"; path: string; schema: Json };

let t: TestServer;
let w: Awaited<ReturnType<typeof fullWorkspace>>;
let routes: Route[] = [];
/** A workspace's own POSTs with a body: an account's sign the person out, and everything after would answer 401. */
let posts: Route[] = [];
let components: Json = {};
/** An id of each table, for the routes that name one. */
const ids = new Map<string, string>();

const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const deref = (s: Json): Json => (typeof s.$ref === "string" ? obj(components[s.$ref.split("/").at(-1) ?? ""]) : s);

/** The table whose row a path's parameter names, where its name doesn't say it. */
const TABLES: [RegExp, string][] = [
  [/\/mail\/|\/mail$/, "mail_accounts"],
  [/\/databases\//, "db_connections"],
  [/\/connectors\//, "connector_connections"],
  [/\/issue-projects\//, "issue_projects"],
  [/\/issue-columns\//, "issue_columns"],
  [/\/agent-groups\//, "agent_groups"],
  [/\/roles\//, "org_roles"],
  [/\/integration-apps\//, "integration_apps"],
  [/\/invite-links\//, "organization_invite_links"],
  [/\/invitations\//, "organization_invitations"],
  [/\/browser-profiles\//, "browser_profiles"],
  [/accounts\//, "machine_accounts"],
  [/\/credentials\//, "provider_credentials"],
  [/\/calendar\//, "calendar_events"],
  [/\/widgets\//, "dashboard_widgets"],
];

const fill = (path: string) =>
  path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const known: Record<string, string> = {
      orgId: w.orgId,
      agentId: w.agentId,
      channelId: w.channelId,
      messageId: w.messageId,
      threadId: w.messageId,
      userId: w.lia,
      routineId: w.routineId,
      slug: "first",
      row: "post",
    };
    if (known[name]) return known[name];
    const table = TABLES.find(([at]) => at.test(path))?.[1] ?? `${name.replace(/Id$/, "")}s`;
    return ids.get(table) ?? crypto.randomUUID();
  });

/** The plainest values a field's type allows, never one that reads as a real choice. */
function plain(raw: Json): unknown[] {
  const s = deref(raw);
  const either = [...((s.anyOf ?? s.oneOf ?? []) as Json[])];
  if (either.length > 0) return either.flatMap(plain);
  if (Array.isArray(s.enum)) return [s.enum[0]];
  const types = Array.isArray(s.type) ? s.type : [s.type];
  const out: unknown[] = types.includes("null") || s.nullable === true ? [null] : [];
  if (types.includes("string")) out.push("", " ", "x", "a\u0000b");
  if (types.includes("boolean")) out.push(false);
  if (types.includes("number") || types.includes("integer")) out.push(0, 1, 1e12);
  if (types.includes("array")) out.push([]);
  if (types.includes("object")) out.push({});
  return out;
}

function bodies(schema: Json): Json[] {
  const s = deref(schema);
  const props = Object.entries(obj(s.properties));
  const required = (s.required as string[] | undefined) ?? [];
  const needed = Object.fromEntries(
    props.filter(([k]) => required.includes(k)).map(([k, v]) => [k, plain(obj(v)).at(-1)]),
  );
  return [
    {},
    { nobodyKnows: 1 },
    needed,
    ...props.flatMap(([k, v]) => plain(obj(v)).map((x) => ({ ...needed, [k]: x }))),
  ];
}

beforeAll(async () => {
  // Names are never looked up: a database connection's made-up host would wait on the network.
  t = await createTestServer({ resolveHost: async () => ["93.184.216.34"] });
  w = await fullWorkspace(t);
  const api = (await (await t.app.request("/api/openapi.json")).json()) as { paths: Json; components: Json };
  components = obj(api.components.schemas);
  for (const [path, at] of Object.entries(api.paths))
    for (const method of ["patch", "put", "post"] as const) {
      const content = obj(obj(obj(obj(at)[method]).requestBody).content);
      if (!path.startsWith("/app/") || !content["application/json"]) continue;
      const route = { method, path: `/api${path}`, schema: obj(obj(content["application/json"]).schema) };
      if (method !== "post") routes.push(route);
      else if (path.startsWith("/app/organizations/{orgId}/")) posts.push(route);
    }
  posts = posts.sort((a, b) => a.path.localeCompare(b.path));
  // The plainest ones first: a field alone may take the workspace somewhere the next route refuses.
  routes = routes.sort((a, b) => a.path.localeCompare(b.path));
  const tables = rowsOf<{ name: string }>(
    await t.db.execute(sql`select c.table_name as name from information_schema.columns c
      join information_schema.columns o on o.table_name = c.table_name and o.column_name = 'org_id'
      where c.table_schema = 'public' and c.column_name = 'id' and c.data_type = 'uuid'`),
  );
  for (const { name } of tables) {
    const [row] = rowsOf<{ id: string }>(
      await t.db.execute(sql`select id from ${sql.identifier(name)} where org_id = ${w.orgId} limit 1`),
    );
    if (row) ids.set(name, row.id);
  }
}, 30_000);
afterAll(() => t?.close());

test("no PATCH or PUT answers a small body with a 500", async () => {
  expect(routes.length).toBeGreaterThan(100);
  const faults: string[] = [];
  const send = async ({ method, path }: Route, json: Json) => {
    const res = await w.ana(fill(path), { method: method.toUpperCase(), json });
    if (res.status === 500) faults.push(`${method.toUpperCase()} ${path} ${JSON.stringify(json)}`);
    else await res.body?.cancel();
  };
  for (const route of routes) for (const json of bodies(route.schema).slice(0, 2)) await send(route, json);
  for (const route of routes) for (const json of bodies(route.schema).slice(2)) await send(route, json);
  expect([...new Set(faults)]).toEqual([]);
}, 60_000);

test("no POST of a workspace answers an empty or nearly empty body with a 500", async () => {
  expect(posts.length).toBeGreaterThan(100);
  const faults: string[] = [];
  let signedOut = 0;
  for (const { path, schema } of posts)
    for (const json of bodies(schema).slice(0, 3)) {
      const res = await w.ana(fill(path), { method: "POST", json });
      if (res.status === 500) faults.push(`POST ${path} ${JSON.stringify(json)}`);
      if (res.status === 401) signedOut++;
      await res.body?.cancel();
    }
  expect(faults).toEqual([]);
  expect(signedOut).toBe(0);
}, 60_000);
