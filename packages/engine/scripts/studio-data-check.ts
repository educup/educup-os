/** Real PostgreSQL + PostgREST compatibility pilot, entirely inside a throwaway
 * private Docker network. No port publishing, project data, accounts or paid services. */

import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { createLocalJWKSet, jwtVerify } from "jose";
import { appIssuer, applicationAssertion, publicSigningKeys, rotateIssuer } from "../src/studio/issuer";
import { managedPlan } from "../src/studio/migrations";
import type { DataGrant } from "../src/studio/providers";

const id = randomUUID();
const net = "ws-network-" + id,
  db = "ws-db-" + id,
  server = "ws-rest-" + id,
  client = "ws-caller-" + id;
const scope = { orgId: randomUUID(), appId: randomUUID() };
const env = { publicUrl: "https://chat.example.org", signingKeys: JSON.stringify(await rotateIssuer()) };
const issuer = appIssuer(env, scope);
const [employee, manager, other, team, elsewhere, release] = Array.from({ length: 6 }, () => randomUUID()) as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const tools = ["--pull", "never", "--network", net, "--memory=480m", "--cpus=1", "--pids-limit=128"];
async function docker(args: string[], input?: string) {
  const p = Bun.spawn(["docker", ...args], {
    stdin: input ? new Blob([input]) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60000,
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  if (code) throw Error("Could not " + args[0] + ": " + err.slice(-550));
  return out.trim();
}
async function ready(check: () => Promise<boolean>) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (await check().catch(() => false)) return;
    await Bun.sleep(150);
  }
  throw Error("Service did not become ready");
}
const sql = (query: string) =>
  docker(["exec", "-i", db, "psql", "-h", "127.0.0.1", "-qtAX", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], query);
const invoke = `const {token,body,url}=await Bun.stdin.json();
const r=await fetch("http://api:3000/"+url,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({payload:body})});
const raw=await r.text();
let result;try{result=JSON.parse(raw)}catch{}
console.log(JSON.stringify({status:r.status,result}));`;
type Call = {
  handler: DataGrant["handler"];
  phase: DataGrant["phase"];
  user?: string;
  teams?: string[];
  scope?: typeof scope;
  payload?: Record<string, unknown>;
  receipt?: string;
  url?: string;
  permission?: DataGrant["permission"];
};
async function call({
  handler,
  phase,
  user = employee,
  teams = [team],
  scope: scopeOf = scope,
  payload = {},
  receipt,
  url = "rpc/workspace_operation",
  permission,
}: Call) {
  const grant: DataGrant = {
    handler,
    collection: "requests",
    phase,
    permission: permission ?? (handler === "decide" ? "decide" : phase === "read" ? "run" : "records"),
    teams,
    receipt,
  };
  const token = await applicationAssertion(env, scopeOf, user, release, grant);
  return JSON.parse(
    await docker(["exec", "-i", client, "bun", "-e", invoke], JSON.stringify({ token, body: payload, url })),
  ) as { status: number; result: Record<string, unknown> };
}
const ok = (response: { status: number; result: Record<string, unknown> }) => {
  if (response.status !== 200)
    throw Error("Unexpected " + response.status + " " + JSON.stringify(response.result).slice(0, 240));
  return response.result;
};
const blocked = (r: { status: number; result: Record<string, unknown> }) =>
  assert([400, 401, 403, 404, 406, 409].includes(r.status), JSON.stringify(r).slice(0, 210));
const cleanup: string[] = [];
await docker(["network", "create", "--internal", net]);
async function start(name: string, args: string[]) {
  await docker(["run", "-d", "--rm", "--name", name, ...tools, ...args]);
  cleanup.unshift(name);
}
try {
  await start(db, [
    "--network-alias",
    "store",
    "--tmpfs",
    "/var/lib/postgresql/data:rw,size=260m",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "postgres:17",
  ]);
  await ready(async () => (await sql("select 1;")) === "1");
  await sql(
    "create role anon nologin;create role authenticated nologin;create role gateway login noinherit; grant anon,authenticated to gateway;",
  );
  // Reproduce the Storage policy surface in PostgreSQL. No real object-storage service or
  // network is required to prove the RLS predicates against a signed user assertion.
  await sql(`create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
    grant usage on schema storage to authenticated;
    grant select,insert,delete on storage.objects to authenticated;
    alter table storage.objects enable row level security;`);
  const migration = managedPlan(scope, issuer, {
    "migrations/001.sql": "create table requests (id uuid primary key, start_date date, days integer not null);",
    "migrations/002.sql":
      "alter table requests add column end_date date; create index by_start on requests (start_date);",
  });
  const startAt = performance.now();
  for (const change of migration) await sql("begin;\n" + change.query + "\ncommit;");
  console.log("Applied", migration.length, "migrations in", Math.round(performance.now() - startAt), "ms");
  await assert.rejects(() =>
    sql("begin;alter table workspace_schema.requests add column partial text; select 1/0;commit;"),
  );
  assert.equal(
    await sql("select count(*) from information_schema.columns where table_name='requests' and column_name='partial';"),
    "0",
  );
  const fileDigest = "f".repeat(64);
  const name = employee + "/" + fileDigest;
  const fileSql = async (user: string, action: "put" | "get" | "remove", query: string, s = scope) => {
    const token = await applicationAssertion(env, s, user, release, undefined, {
      capability: "storage",
      file_action: action,
      file_digest: fileDigest,
    });
    const { payload } = await jwtVerify(token, createLocalJWKSet(publicSigningKeys(env)), {
      issuer: appIssuer(env, s),
      audience: appIssuer(env, s),
    });
    return sql(
      "begin;set local role authenticated;set local request.jwt.claims='" +
        JSON.stringify(payload).replaceAll("'", "''") +
        "';" +
        query +
        ";commit;",
    );
  };
  const writeFile = "insert into storage.objects values('workspace-private','" + name + "')";
  const countFiles = "select count(*) from storage.objects";
  const own = (query: string) => fileSql(employee, "get", query);
  await assert.rejects(() => own(writeFile));
  await assert.rejects(() => fileSql(randomUUID(), "put", writeFile));
  await assert.rejects(() => fileSql(employee, "put", writeFile.replace(fileDigest, "e".repeat(64))));
  await fileSql(employee, "put", writeFile);
  assert.equal(await own(countFiles), "1");
  assert.equal(await fileSql(randomUUID(), "get", countFiles), "0");
  assert.equal(await fileSql(employee, "get", countFiles, { ...scope, appId: randomUUID() }), "0");
  await own("delete from storage.objects");
  await fileSql(randomUUID(), "remove", "delete from storage.objects");
  assert.equal(await own(countFiles), "1");
  await fileSql(employee, "remove", "delete from storage.objects");
  assert.equal(await own(countFiles), "0");
  console.log("Private object RLS checked with user, app, path and operation changes");
  await start(server, [
    "--network-alias",
    "api",
    "-e",
    "PGRST_DB_URI=postgres://gateway@store/postgres",
    "-e",
    "PGRST_DB_SCHEMAS=public",
    "-e",
    "PGRST_DB_ANON_ROLE=anon",
    "-e",
    "PGRST_JWT_SECRET=" + JSON.stringify(publicSigningKeys(env)),
    "-e",
    "PGRST_JWT_AUD=" + issuer,
    "-e",
    "PGRST_LOG_LEVEL=error",
    "public.ecr.aws/supabase/postgrest:v14.14",
  ]);
  await start(client, [
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--user",
    "1000:1000",
    "--read-only",
    "--entrypoint",
    "/bin/sleep",
    "oven/bun:1.5.0-slim",
    "infinity",
  ]);
  await ready(async () => {
    await docker(["exec", client, "bun", "-e", 'const r=await fetch("http://api:3000/");if(!r.ok)process.exit(1)']);
    return true;
  });
  const read = { phase: "read", handler: "list" } as const;
  assert.deepEqual(ok(await call(read)), { items: [] });
  const receipt = randomUUID(),
    payload = { title: "Personal leave", teamId: team, days: 3 };
  const add = { phase: "commit", handler: "create", receipt, payload } as const;
  const expected = ok(await call({ ...add, phase: "check" }));
  assert.deepEqual(ok(await call(read)), { items: [] });
  await assert.rejects(() => sql("set role authenticated;select * from workspace_store.binding;"));
  blocked(await call({ ...read, url: "records" }));
  blocked(await call({ ...add, receipt: randomUUID(), teams: [elsewhere] }));
  const [a, b] = await Promise.all([call(add), call(add)]);
  const created = ok(a);
  assert.deepEqual(ok(b), created);
  assert.deepEqual(created, expected);
  assert.equal(created.id, receipt);
  assert.equal(created.ownerId, employee);
  assert.deepEqual(ok(await call(read)), { items: [created] });
  blocked(await call({ ...add, payload: { ...payload, days: 4 } }));
  assert.deepEqual(ok(await call({ ...read, user: other })), { items: [] });
  const group = { ...read, permission: "team", user: manager } as const;
  assert.deepEqual(ok(await call(group)), { items: [created] });
  assert.deepEqual(ok(await call({ ...group, teams: [elsewhere] })), { items: [] });
  const decide = {
    phase: "commit",
    handler: "decide",
    user: manager,
    receipt: randomUUID(),
    payload: { id: receipt, revision: 1, decision: "approved" },
  } as const;
  blocked(await call({ ...decide, user: employee }));
  blocked(await call({ ...decide, teams: [elsewhere] }));
  blocked(await call({ ...decide, scope: { ...scope, appId: randomUUID() } }));
  blocked(await call({ ...read, scope: { ...scope, orgId: randomUUID() } }));
  const before = ok(await call({ ...decide, phase: "check" }));
  const accepted = ok(await call(decide));
  assert.deepEqual(accepted, before);
  assert.equal(accepted.status, "approved");
  assert.equal(accepted.revision, 2);
  assert.deepEqual(ok(await call(decide)), accepted);
  blocked(await call({ ...decide, receipt: randomUUID() }));
  blocked(
    await call({ handler: "delete", phase: "commit", receipt: randomUUID(), payload: { id: receipt, revision: 2 } }),
  );
  assert.equal(await sql("select count(*) from workspace_store.effects;"), "2");
  assert.equal(await sql("select count(*) from workspace_store.records;"), "1");
  console.log(
    "Verified ES256, audience, scope, RLS, team visibility, revocation on refresh, approval and idempotent retries.",
  );
} finally {
  const errors = [];
  for (const name of cleanup) {
    try {
      await docker(["rm", "-f", name]);
    } catch {
      errors.push(name);
    }
  }
  await docker(["network", "rm", net]);
  assert.deepEqual(errors, [], "Test containers were not removed");
}
