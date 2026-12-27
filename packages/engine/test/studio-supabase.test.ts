import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "@agenteschat/db";
import { createLocalJWKSet, jwtVerify } from "jose";
import { apps, jobs, records, type Scope } from "../src/studio/access";
import { decidePublication, releaseQueue, requestPublication } from "../src/studio/activation";
import { decideOperation, invokeOperation, operationReceipts } from "../src/studio/business";
import { appIssuer, publicSigningKeys, rotateIssuer } from "../src/studio/issuer";
import { compatibleSql, managedPlan } from "../src/studio/migrations";
import { type Providers, zeroRates } from "../src/studio/providers";
import { workOnce } from "../src/studio/queue";
import { listWork, requestWork } from "../src/studio/requests";
import { acceptDraft } from "../src/studio/review";
import { supabaseProvider } from "../src/studio/supabase";
import { backendName } from "../src/studio/supabase-api";
import { authorizeSpend } from "../src/studio/usage";
import { projectFixture } from "./studio-fixture";

const config = {
  organization: "approved-company",
  accessToken: "test-management-key-" + randomUUID(),
  regions: ["us-east-1"],
};
const ref = "a".repeat(20),
  preview = "b".repeat(20);
const ok = async () => {};
async function mock(s: Scope) {
  const env = { publicUrl: "https://os.example.org", signingKeys: JSON.stringify(await rotateIssuer()) };
  const issuer = appIssuer(env, s);
  const state = {
    created: 0,
    registered: 0,
    lost: false,
    allocated: false,
    access: true,
    protected: false,
    branches: 0,
    closed: 0,
    validated: 0,
    rpc: 0,
    failAt: 0,
    projectName: "",
    binding: issuer,
    branchesActive: false,
    ready: true,
    primary: [] as string[],
    scratch: [] as string[],
    events: [] as string[],
  };
  const branch = {
    id: randomUUID(),
    parent_project_ref: ref,
    project_ref: preview,
    name: "",
    status: "MIGRATIONS_PASSED",
    persistent: false,
    is_default: false,
    with_data: false,
  };
  const key = "sb_publishable_" + randomUUID().replaceAll("-", "");
  const api = async (url: string, init: RequestInit) => {
    const u = new URL(url),
      verb = init.method ?? "GET";
    const payload = typeof init.body === "string" ? JSON.parse(init.body) : {};
    const headers = new Headers(init.headers);
    expect(init.redirect).toBe("error");
    if (u.hostname !== "api.supabase.com") {
      expect(u.origin).toBe("https://" + ref + ".supabase.co");
      expect(headers.get("apikey")).toBe(key);
      expect(headers.get("authorization")).not.toContain(config.accessToken);
      const token = headers.get("authorization")?.slice(7) ?? "";
      const { payload: claims } = await jwtVerify(token, createLocalJWKSet(publicSigningKeys(env)), {
        audience: issuer,
        issuer,
      });
      expect(claims).toMatchObject({
        role: "authenticated",
        org_id: s.orgId,
        app_id: s.appId,
        environment: "production",
      });
      state.rpc++;
      if (claims.operation === "list") return Response.json({ items: [] });
      expect(claims).toMatchObject({ operation: "create", collection: "requests", permission: "records" });
      if (claims.phase === "commit") state.events.push(String(claims.receipt));
      return Response.json({
        id: claims.receipt,
        ownerId: claims.sub,
        revision: 1,
        status: "pending",
        fields: payload.payload,
      });
    }
    expect(headers.get("authorization")).toBe("Bearer " + config.accessToken);
    const path = u.pathname.slice(3);
    const details = () => ({
      ref,
      name: state.projectName,
      organization_slug: state.access ? config.organization : "other",
      is_branch: false,
      region: config.regions[0],
      status: "ACTIVE_HEALTHY",
    });
    if (path === "/organizations/" + config.organization + "/projects") {
      const projects = state.allocated ? [details()] : [];
      return Response.json({ projects, pagination: { count: projects.length } });
    }
    if (path === "/projects" && verb === "POST") {
      state.allocated = true;
      state.created++;
      state.projectName = payload.name;
      expect(payload.data_api_exposed_schemas).toEqual(["public"]);
      expect(payload.data_api_revoke_default_privileges).toBeTrue();
      if (state.lost) {
        state.lost = false;
        throw Error("lost response");
      }
      return Response.json(details());
    }
    if (path === "/projects/" + ref) return Response.json(details());
    if (path.endsWith("/config/auth/third-party-auth")) {
      if (verb === "GET") return Response.json(state.registered ? [{ oidc_issuer_url: state.binding }] : []);
      expect(payload).toEqual({ oidc_issuer_url: issuer });
      state.registered++;
      return Response.json(payload);
    }
    if (path.endsWith("/api-keys")) {
      expect(u.searchParams.get("reveal")).toBe("false");
      return Response.json([{ name: "public", type: "publishable", api_key: key }]);
    }
    if (path.endsWith("/branches")) {
      if (verb === "GET")
        return Response.json(
          state.branchesActive
            ? [
                {
                  ...branch,
                  is_default: state.protected,
                  status: state.ready ? "MIGRATIONS_PASSED" : "RUNNING_MIGRATIONS",
                },
              ]
            : [],
        );
      expect(payload).toMatchObject({ is_default: false, persistent: false, with_data: false, secrets: {} });
      state.branchesActive = true;
      state.branches++;
      branch.name = payload.branch_name;
      return Response.json({ ...branch, status: state.ready ? "MIGRATIONS_PASSED" : "RUNNING_MIGRATIONS" });
    }
    if (path === "/branches/" + branch.id && verb === "DELETE") {
      state.closed++;
      state.branchesActive = false;
      state.scratch = [];
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/database/migrations")) {
      const history = path.includes(ref) ? state.primary : state.scratch;
      if (verb === "GET") return Response.json(history.map((name, n) => ({ name, version: "v" + n })));
      if (state.failAt === history.length + 1) return Response.json({ message: "sensitive data" }, { status: 400 });
      history.push(payload.name);
      expect(payload.query).toContain("workspace_");
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/database/query/read-only")) {
      state.validated++;
      expect(payload.parameters).toEqual([s.orgId, s.appId, issuer]);
      return Response.json([{ bound: true, registered: true, isolated: true }]);
    }
    throw Error("Unexpected management API endpoint");
  };
  const backend = supabaseProvider(config, env, api as unknown as typeof fetch);
  return { state, env, issuer, backend };
}
test("managed provisioning reconciles a lost response, disables unsafe retries and checks organization, data isolation, branch ownership and region", async () => {
  const scope = { orgId: randomUUID(), appId: randomUUID() };
  const { state, backend } = await mock(scope);
  const j = { id: randomUUID(), request: { region: "us-east-1" }, result: {}, attempts: 1 };
  state.lost = true;
  await expect(backend.provision(scope, j, ok)).rejects.toThrow("unconfirmed");
  j.attempts++;
  expect(await backend.provision(scope, j, ok)).toEqual({ projectId: ref, region: "us-east-1" });
  expect(state.created).toBe(1);
  expect(state.projectName).toBe(backendName(scope, j.id));
  state.allocated = false;
  await expect(backend.provision(scope, j, ok)).rejects.toThrow("creation_unconfirmed");
  expect(state.created).toBe(1);
  state.allocated = true;
  const candidate = {
    ...scope,
    draftId: randomUUID(),
    projectId: ref,
    key: randomUUID(),
    revision: "c".repeat(64),
    files: { "migrations/001.sql": "create table inventory (id uuid primary key, label text);" },
    previous: {},
    timeoutSeconds: 5,
  };
  state.access = false;
  await expect(backend.test(candidate, ok)).rejects.toThrow("backend_scope");
  state.access = true;
  state.ready = false;
  await expect(backend.test(candidate, ok)).rejects.toThrow("preview_starting");
  state.ready = true;
  state.protected = true;
  await expect(backend.test(candidate, ok)).rejects.toThrow("backend_scope");
  expect(state.closed).toBe(0);
  state.protected = false;
  expect((await backend.test({ ...candidate, canStart: false }, ok)).passed).toBeTrue();
  expect(state.branches).toBe(1);
  expect(state.closed).toBe(1);
  expect(state.primary).toHaveLength(0);
  await expect(backend.test({ ...candidate, canStart: false }, ok)).rejects.toThrow("branch_unconfirmed");
  expect(state.branches).toBe(1);
});
test("additive migrations resume at the last known step, rollback is read-only and a changed history or issuer stops activation", async () => {
  const s = { appId: randomUUID(), orgId: randomUUID() };
  const { state, backend, issuer } = await mock(s);
  state.projectName = backendName(s, randomUUID());
  const one = { "migrations/01.sql": "create table requests (id uuid primary key, start_day date);" };
  const two = {
    ...one,
    "migrations/02.sql": "alter table requests add notes text;create index requests_start on requests (start_day);",
  };
  const request = { projectId: ref, files: two, previous: {}, restore: false, releaseKey: randomUUID() };
  const plan = managedPlan(s, issuer, two);
  state.failAt = 3;
  await expect(backend.promote(s, request, ok)).rejects.toMatchObject({
    lastApplied: plan[1]?.name,
    reason: "backend_rejected",
  });
  expect(state.primary).toHaveLength(2);
  state.failAt = 0;
  expect((await backend.promote(s, request, ok)).lastApplied).toBe(plan[2]?.name);
  expect(state.primary).toEqual(plan.map((x) => x.name));
  const before = [...state.primary];
  const rollback = { ...request, files: one, previous: two, restore: true };
  expect((await backend.promote(s, rollback, ok)).compatible).toBeTrue();
  expect(state.primary).toEqual(before);
  state.binding = "https://other.example.org";
  await expect(backend.promote(s, rollback, ok)).rejects.toThrow("backend_scope");
  state.binding = issuer;
  state.primary[1] = "workspace_step_modified";
  await expect(backend.promote(s, rollback, ok)).rejects.toThrow("migration_history");
  for (const invalid of [
    "drop table requests",
    "alter table request drop name",
    "select now()",
    "create table records (status text default 'pending')",
    "create table public.jobs (id uuid)",
    "alter table requests add title text not null",
  ])
    expect(() => compatibleSql(invalid)).toThrow();
});
test("the real queue requires spending approval, directs only managed calls to the dedicated project and commits a receipt once", async () => {
  const f = await projectFixture("leave");
  try {
    const { db, admin, editor, appId, orgId } = f;
    const scope = { orgId, appId };
    const { state, env, backend } = await mock(scope);
    await db.update(apps).set({ backend: "managed" }).where(eq(apps.appId, appId));
    const profiles: Providers = {
      rates: zeroRates,
      publicUrl: env.publicUrl,
      database: backend,
      hosting: {
        async deploy(_s, input, guard) {
          await guard();
          return { verified: true, deployment: "proof1", origin: "https://live.example.org", digest: input.digest };
        },
        async domain() {
          throw Error("unexpected");
        },
      },
    };
    const job = await requestWork(db, editor, profiles, {
      appId,
      expected: 2,
      kind: "provision_backend",
      region: "us-east-1",
      key: randomUUID(),
    });
    expect(job.state).toBe("approval");
    expect(await workOnce(db, profiles, scope)).toBeUndefined();
    const estimate = (await listWork(db, admin, { appId, jobId: job.jobId, offset: 0 })).items[0]?.estimate;
    if (!estimate) throw Error("Missing cost confirmation");
    await authorizeSpend(db, admin, { appId, jobId: job.jobId, approval: estimate, approve: true });
    expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
    const v = await f.accept(await f.edit(await f.open(), "web/notes.txt", "Test"));
    const publish = await requestPublication(db, editor, { appId, version: v, expected: null, key: randomUUID() });
    const approval = (await releaseQueue(db, admin, appId)).jobs.find((j) => j.jobId === publish.jobId)?.approval;
    if (!approval) throw Error("Missing release approval");
    await decidePublication(db, admin, appId, publish.jobId, approval, true);
    expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
    expect(state.primary).toHaveLength(1);
    await expect(invokeOperation(db, admin, appId, "list_requests", {})).rejects.toThrow("database unavailable");
    expect(await invokeOperation(db, admin, appId, "list_requests", {}, undefined, backend)).toMatchObject({
      result: { items: [] },
    });
    await invokeOperation(db, admin, appId, "request_leave", { title: "Request", days: 2 }, randomUUID(), backend);
    const decision = (await operationReceipts(db, admin, appId))[0];
    if (!decision) throw Error("Missing decision");
    const apply = () => decideOperation(db, admin, appId, decision.receiptId, decision.approval, true, backend);
    expect(await apply()).toMatchObject({ status: "done" });
    expect(await apply()).toMatchObject({ status: "done" });
    expect(state.events).toEqual([decision.receiptId]);
    expect(state.rpc).toBe(3);
    expect(await db.select().from(records).where(eq(records.appId, appId))).toEqual([]);
    // Promote two additive changes, restore twice, and move forward again. Each restore must
    // validate the latest applied schema, including when the active frontend is much older.
    const releases = () => releaseQueue(db, admin, appId);
    const initial = (await releases()).active;
    if (!initial) throw Error("Missing initial release");
    const deploy = async (version: string, target?: string) => {
      const expected = (await releases()).active;
      const job = await requestPublication(db, admin, { appId, version, expected, target, key: randomUUID() });
      const next = (await releases()).jobs.find((j) => j.jobId === job.jobId)?.approval;
      if (!next) throw Error("Missing approval");
      await decidePublication(db, admin, appId, job.jobId, next, true);
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
      const release = (await releases()).releases[0];
      if (!release) throw Error("Missing deployment");
      expect(release.sha).toBe(version);
      return release;
    };
    async function migrate(id: string, sql: string) {
      const draft = await f.edit(await f.open(), "migrations/" + id + ".sql", sql);
      await f.submit(draft);
      state.scratch = [];
      const request = await requestWork(db, editor, profiles, { ...draft.ref, kind: "checks", key: randomUUID() });
      expect(request.state).toBe("queued");
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
      const decision = await f.review(draft);
      const result = await acceptDraft(db, admin, decision);
      if (result.state !== "accepted") throw Error("Missing version");
      return deploy(result.version);
    }
    const first = await migrate("01", "create table balances (id uuid primary key);");
    const latest = await migrate("02", "alter table balances add hours integer;");
    const history = state.primary.slice();
    expect(history).toHaveLength(3);
    expect((await deploy(first.sha, first.id)).schemaSource).toBe(latest.sha);
    expect((await deploy(v, initial)).schemaSource).toBe(latest.sha);
    expect((await deploy(latest.sha, latest.id)).schemaRevision).toBe(history.at(-1));
    expect(state.primary).toEqual(history);
    const logs = await db.select().from(jobs).where(eq(jobs.appId, appId));
    expect(JSON.stringify(logs)).not.toContain(config.accessToken);
  } finally {
    await f.close();
  }
});
