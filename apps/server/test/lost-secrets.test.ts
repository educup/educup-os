import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  createFakeComposioClient,
  createFakeDatabaseDriver,
  createFakeMailConnector,
  createFakeMailPoller,
  createFakeMailTester,
  createFakeS3,
} from "@agenteschat/adapters";
import { type Database, eq, rowsOf, schema, sql } from "@agenteschat/db";
import { createLocalKeyWrapper, sealSecret } from "@agenteschat/engine";
import { PGlite } from "@electric-sql/pglite";
import { type FullWorkspace, fullWorkspace } from "./full-workspace";
import { createTestServer, type TestServer } from "./harness";

/**
 * Every secret the server keeps, once it can't open any of them (as after AGENTES_SECRET changed): whoever changes or
 * removes what has one is told what to give again, never "something went wrong on our side", and giving it works. Every
 * route about such things is called with small and plain bodies, read from the app's own OpenAPI, so a new one is
 * covered by itself. A new table that seals something fails here until `lostSecrets` has a row of it.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

let t: TestServer;
let w: FullWorkspace;
let tables: PGlite;
let ids: Record<string, string> = {};

const S3 = {
  host: "s3.example.com",
  region: "auto",
  accessKeyId: "AKIAEXAMPLE",
  secretAccessKey: "secret-of-the-bucket",
};
const BUCKET = {
  provider: "other",
  endpoint: `https://${S3.host}`,
  region: S3.region,
  bucket: "team-files",
  prefix: null,
  pathStyle: true,
  accessKeyId: S3.accessKeyId,
  secretAccessKey: S3.secretAccessKey,
};

/** Sealed for minutes, for one sign-in or one send: nobody changes or removes one. */
const PASSING = new Set(["oauth_states", "mcp_event_subscriptions"]);

const api = (path: string, init?: Parameters<FullWorkspace["ana"]>[1]) =>
  w.ana(`/api/app/organizations/${w.orgId}${path}`, init);
const answer = async (res: Response) => [res.status, await res.json().catch(() => null)] as [number, Json];

/** One of each thing that keeps a secret, all of them sealed by a server with another AGENTES_SECRET. */
async function lostSecrets(db: Database) {
  const { orgId, owner, agentId } = w;
  const s = await sealSecret(createLocalKeyWrapper("the secret this server had before"), "old", "any");
  const sealed = { secretCiphertext: s.ciphertext, wrappedDataKey: s.wrappedDataKey, kekId: s.kekId };
  const hooked = { webhookWrappedDataKey: s.wrappedDataKey, webhookKekId: s.kekId };
  const mine = { orgId, createdByUserId: owner };
  await db.insert(schema.mailAccounts).values({
    ...mine,
    ...sealed,
    provider: "imap",
    via: "imap",
    address: "lost@example.com",
    username: "lost@example.com",
    imapHost: "mail.example.com",
    imapPort: 993,
    smtpHost: "mail.example.com",
    smtpPort: 587,
    label: "Lost",
    status: "active",
  });
  for (const [connector, authType] of [
    ["custom:lost", "api_key"],
    ["github", "oauth"],
  ] as const)
    await db.insert(schema.connectorConnections).values({
      ...mine,
      ...sealed,
      connector,
      label: `Lost ${authType}`,
      serverUrl: "https://lost.example.com/mcp",
      authType,
      toolPrefix: `lost_${authType}`,
    });
  await db.insert(schema.vaultConnections).values({ ...mine, ...sealed, kind: "onepassword", label: "Lost" });
  for (const kind of ["login", "key", "contact"])
    await db.insert(schema.vaultItems).values({
      ...mine,
      ...sealed,
      kind,
      title: `Lost ${kind}`,
      website: kind === "login" ? "https://example.com" : null,
      ownerUserId: owner,
    });
  await db.insert(schema.webhookEndpoints).values([
    { ...mine, ...sealed, provider: "github" },
    { ...mine, ...sealed, provider: "sentry", secretSetAt: new Date() },
  ]);
  const proxy = { scheme: "http" as const, host: "proxy.example.com", port: 8080, hasAuth: true };
  await db.insert(schema.agentProxies).values({ ...mine, ...sealed, ...proxy });
  for (const name of ["typesafe", "giphy", "speech", "github_app"])
    await db.insert(schema.instanceSecrets).values({
      name,
      ciphertext: s.ciphertext,
      wrappedDataKey: s.wrappedDataKey,
      kekId: s.kekId,
      keyHint: "abcd",
    });
  await db.insert(schema.externalAgents).values({
    ...hooked,
    agentId,
    orgId,
    webhookUrl: "https://hook.example.com/wake",
    webhookKeyCiphertext: s.ciphertext,
    webhookAuth: "hmac",
  });
  await db.update(schema.integrationApps).set({ ...hooked, webhookSecretCiphertext: s.ciphertext });
  await db.update(schema.oauthClients).set({ ...sealed, tokenAuthMethod: "client_secret_post" });
  await db
    .update(schema.routineHooks)
    .set({ secretCiphertext: s.ciphertext, secretWrappedKey: s.wrappedDataKey, secretKekId: s.kekId });
  // What the workspace had sealed already is lost too.
  const columns = rowsOf<{ table: string; column: string }>(
    await db.execute(sql`select table_name as table, column_name as column from information_schema.columns
      where table_schema = 'public' and column_name like '%wrapped%key'`),
  );
  const empty: string[] = [];
  for (const { table, column } of columns) {
    const at = sql.identifier(column);
    const lost = rowsOf(
      await db.execute(
        sql`update ${sql.identifier(table)} set ${at} = ${s.wrappedDataKey} where ${at} is not null returning 1`,
      ),
    );
    if (lost.length === 0 && !column.startsWith("webhook_previous") && !PASSING.has(table)) empty.push(table);
  }
  // A table that seals something and has no row here: `lostSecrets` needs one.
  expect(empty).toEqual([]);
  const id = async (query: ReturnType<typeof sql>) => rowsOf<{ id: string }>(await db.execute(query))[0]?.id ?? "";
  ids = {
    mail: await id(sql`select id from mail_accounts where label = 'Lost'`),
    connector: await id(sql`select id from connector_connections where label = 'Lost api_key'`),
    github: await id(sql`select id from connector_connections where label = 'Lost oauth'`),
    vault: await id(sql`select id from vault_connections`),
    login: await id(sql`select id from vault_items where kind = 'login'`),
    key: await id(sql`select id from vault_items where kind = 'key'`),
    contact: await id(sql`select id from vault_items where kind = 'contact'`),
    database: await id(sql`select id from db_connections where label = 'First'`),
    credential: await id(sql`select id from provider_credentials where label = 'First'`),
    app: await id(sql`select id from integration_apps limit 1`),
  };
}

beforeAll(async () => {
  tables = new PGlite();
  await tables.exec("create table orders (id serial primary key)");
  const s3 = createFakeS3({ ...S3, buckets: [BUCKET.bucket] });
  const refused = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
  const mailbox = createFakeMailConnector().connector;
  t = await createTestServer({
    resolveHost: async () => ["93.184.216.34"],
    databases: createFakeDatabaseDriver({ db: tables }),
    mail: {
      composio: { client: createFakeComposioClient().client, connector: mailbox },
      imap: {
        connector: mailbox,
        poller: createFakeMailPoller().poller,
        tester: createFakeMailTester().tester,
        presets: [],
      },
    },
    mcpConnect: async () => {
      throw new Error("no server");
    },
    s3Fetch: s3.fetch,
    http: refused,
    jevFetch: refused,
    giphyFetch: refused,
    speechFetch: refused,
    externalFetch: refused,
  });
  w = await fullWorkspace(t);
  // The workspace's own bucket, tested and turned on by its owner before the server's key changed.
  expect((await api("/storage/test", { json: BUCKET })).status).toBe(200);
  expect((await api("/storage", { method: "PUT", json: { kind: "s3", s3: BUCKET } })).status).toBe(200);
  await lostSecrets(t.db);
}, 60_000);
afterAll(async () => {
  await t?.close();
  await tables?.close();
});

test("a database asks for its password again, and works with it", async () => {
  const at = `/databases/${ids.database}`;
  expect((await api(at, { method: "PATCH", json: { label: "Renamed" } })).status).toBe(200);
  const refusal = [400, { error: { code: "database.password_required", message: "Give the database password" } }];
  expect(await answer(await api(at, { method: "PATCH", json: { database: "reports" } }))).toEqual(refusal as never);
  expect(await answer(await api(`${at}/tables`))).toEqual(refusal as never);
  expect((await api(at, { method: "PATCH", json: { password: "a-new-password" } })).status).toBe(200);
  expect((await api(at, { method: "PATCH", json: { database: "reports" } })).status).toBe(200);
  expect(await answer(await api(`${at}/tables`))).toMatchObject([200, { tables: [{ name: "orders" }] }]);
});

test("a mailbox asks for its password again, and works with it", async () => {
  const at = `/mail/accounts/${ids.mail}`;
  expect(await answer(await api(`${at}/folders`))).toMatchObject([400, { error: { code: "mail.password_required" } }]);
  expect((await api(at, { method: "PATCH", json: { password: "a-new-password" } })).status).toBe(200);
  expect((await api(`${at}/folders`)).status).toBe(200);
});

test("the workspace's bucket asks for its secret again, and the same one opens it again", async () => {
  const { secretAccessKey: _, ...withoutSecret } = BUCKET;
  const [status, tested] = await answer(await api("/storage/test", { json: withoutSecret }));
  expect([status, tested.ok]).toEqual([200, false]);
  const save = (s3: Json) => api("/storage", { method: "PUT", json: { kind: "s3", s3 } });
  expect(await answer(await save(withoutSecret))).toMatchObject([
    400,
    { error: { code: "storage.credentials_required" } },
  ]);
  expect((await save(BUCKET)).status).toBe(200);
  expect(await answer(await api("/storage/test", { json: withoutSecret }))).toMatchObject([200, { ok: true }]);
});

test("GitHub's webhook gets a new secret to paste, Sentry's is pasted again", async () => {
  // As with none made yet: the form makes it on opening.
  expect(await answer(await api("/webhooks/github"))).toMatchObject([200, { id: null, url: null, secret: null }]);
  const [, made] = await answer(await api("/webhooks/github", { method: "PUT", json: {} }));
  expect(made).toMatchObject({ id: expect.any(String), url: expect.any(String), secret: expect.any(String) });
  expect(await answer(await api("/webhooks/github"))).toMatchObject([200, { id: made.id, secret: made.secret }]);
  expect(await answer(await api("/webhooks/sentry"))).toMatchObject([200, { secretSet: false, secret: null }]);
  // What Sentry sends meanwhile is refused, as with another secret.
  const [sentry] = await t.db
    .select()
    .from(schema.webhookEndpoints)
    .where(eq(schema.webhookEndpoints.provider, "sentry"));
  const sent = await t.app.request(`/api/webhooks/sentry/${sentry?.id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(sent.status).toBeLessThan(500);
  const pasted = await api("/webhooks/sentry/secret", { method: "PUT", json: { secret: "sentry-client-secret" } });
  expect(await answer(pasted)).toMatchObject([200, { secretSet: true }]);
});

test("an agents' proxy is tested only once its address is given again", async () => {
  const tested = await api("/agent-proxies/test", { json: { machineId: null } });
  expect(await answer(tested)).toMatchObject([400, { error: { code: "proxy.invalid" } }]);
});

// ── Every route about them ───────────────────────────────────────────────────

const KEEPS_ONE =
  /database|mail|connector|vault|storage|hook|external-agent|integration-app|prox|credential|personal-keys|gif-key|speech-key|jev|github-app|voice/;
const METHODS = ["get", "patch", "put", "post", "delete"] as const;
let components: Json = {};
const deref = (s: Json): Json => (typeof s.$ref === "string" ? obj(components[s.$ref.split("/").at(-1) ?? ""]) : s);

/** The plainest values a field's type allows, the first one that could be real. */
function plain(raw: Json, field: string): unknown[] {
  const s = deref(raw);
  const either = (s.anyOf ?? s.oneOf ?? []) as Json[];
  if (either.length > 0) return either.flatMap((e) => plain(e, field));
  if (s.const !== undefined) return [s.const];
  if (Array.isArray(s.enum)) return [s.enum[0]];
  const types = Array.isArray(s.type) ? s.type : [s.type];
  const out: unknown[] = [];
  if (types.includes("string"))
    out.push(
      /url|address|endpoint/i.test(field)
        ? "https://new.example.com/x"
        : /host/i.test(field)
          ? "new.example.com"
          : "a-new-value-123456",
      "",
    );
  if (types.includes("boolean")) out.push(true, false);
  if (types.includes("number") || types.includes("integer")) out.push(5432);
  if (types.includes("array")) out.push([]);
  if (types.includes("object")) out.push({});
  if (types.includes("null")) out.push(null);
  return out;
}

/** Which things a route is called on: each kind of vault item and connection, each service. */
function pathsOf(path: string) {
  const known: Record<string, string | undefined> = {
    orgId: w.orgId,
    agentId: w.agentId,
    channelId: w.channelId,
    routineId: w.hookedRoutineId,
    accountId: ids.mail,
    serverId: ids.connector,
    itemId: ids.login,
    credentialId: ids.credential,
    appId: ids.app,
    provider: "github",
    connector: "github",
    presetId: "notion",
    connectionId: /database/.test(path) ? ids.database : /vault/.test(path) ? ids.vault : ids.connector,
  };
  const others = /vault\/items/.test(path)
    ? [{ itemId: ids.key }, { itemId: ids.contact }]
    : /connectors\/\{connectionId/.test(path)
      ? [{ connectionId: ids.github }]
      : /webhooks\//.test(path)
        ? [{ provider: "sentry" }]
        : [];
  return [{}, ...others].map((other) => {
    const values: Record<string, string | undefined> = { ...known, ...other };
    return `/api${path.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? crypto.randomUUID())}`;
  });
}

test("no route that shows, changes or removes one answers with a 500", async () => {
  await lostSecretsAgain();
  const doc = (await (await t.app.request("/api/openapi.json")).json()) as { paths: Json; components: Json };
  components = obj(doc.components.schemas);
  const faults = new Set<string>();
  let removed = 0;
  // Removed last: what is gone can't be changed.
  for (const method of METHODS)
    for (const [path, at] of Object.entries(doc.paths)) {
      const route = obj(obj(at)[method]);
      if (!path.startsWith("/app/") || !KEEPS_ONE.test(path) || !obj(at)[method]) continue;
      const schemaOf = deref(obj(obj(obj(obj(route.requestBody).content)["application/json"]).schema));
      const props = Object.entries(obj(schemaOf.properties)).map(([k, v]) => [k, plain(obj(v), k)] as const);
      const all = Object.fromEntries(props.map(([k, values]) => [k, values[0]]));
      const required = (schemaOf.required as string[] | undefined) ?? [];
      const needed = Object.fromEntries(required.map((k) => [k, all[k]]));
      const bodies: (Json | undefined)[] = route.requestBody
        ? [{}, needed, all, ...props.flatMap(([k, values]) => values.map((v) => ({ ...needed, [k]: v })))]
        : [method === "post" || method === "put" ? {} : undefined];
      for (const to of pathsOf(path))
        for (const json of bodies) {
          const res = await w.ana(to, { method: method.toUpperCase(), ...(json ? { json } : {}) });
          if (res.status === 500) faults.add(`${method.toUpperCase()} ${path} ${JSON.stringify(json ?? null)}`);
          if (method === "delete" && res.ok) removed++;
          await res.body?.cancel();
        }
    }
  expect([...faults]).toEqual([]);
  expect(removed).toBeGreaterThan(10);
}, 60_000);

/** The tests before this one gave some of them again: lost once more. */
async function lostSecretsAgain() {
  const s = await sealSecret(createLocalKeyWrapper("another secret"), "old", "any");
  for (const table of ["db_connections", "mail_accounts", "storage_configs", "webhook_endpoints"])
    await t.db.execute(
      sql`update ${sql.identifier(table)} set wrapped_data_key = ${s.wrappedDataKey} where wrapped_data_key is not null`,
    );
}
