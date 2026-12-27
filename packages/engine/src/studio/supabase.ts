import { z } from "zod";
import { sha256 } from "../crypto";
import { ConflictError, ForbiddenError } from "../errors";
import type { Files, Scope } from "./access";
import { callFunction, prepareFunctions } from "./edge-functions";
import { appIssuer, applicationAssertion, type IssuerSettings } from "./issuer";
import { compatibleHistory, migrationsOf, readManifest } from "./manifest";
import { managedPlan, type Step, unapplied } from "./migrations";
import { type DatabaseProvider, invalid, ProviderFailure, type Recheck } from "./providers";
import { personalFile } from "./storage";
import { databaseBranch, declined, endpoint, SupabaseApi, type SupabaseConfig, waiting } from "./supabase-api";

const migrationList = z.array(z.object({ version: z.string(), name: z.string().nullish() }));
const smoke = z.array(z.object({ registered: z.boolean(), bound: z.boolean(), isolated: z.boolean() })).length(1);
const smokeQuery = `select to_regprocedure('public.workspace_operation(jsonb)') is not null as registered,
 exists(select 1 from workspace_store.binding where organization_id=$1::uuid and application_id=$2::uuid and issuer=$3::text) as bound,
 (select coalesce(bool_and(relrowsecurity and relforcerowsecurity),false) and count(*)=2 from pg_class
  where oid in ('workspace_store.records'::regclass,'workspace_store.effects'::regclass)) as isolated`;

async function history(api: SupabaseApi, ref: string) {
  const entries = await api.request(endpoint(ref) + "/database/migrations", migrationList);
  return entries.sort((a, b) => a.version.localeCompare(b.version)).map((entry) => entry.name ?? "");
}

async function applyOrdered(api: SupabaseApi, s: Scope, ref: string, plan: Step[], restore: boolean, guard: Recheck) {
  const before = await history(api, ref);
  const pending = unapplied(plan, before, restore);
  let lastApplied = plan[plan.length - pending.length - 1]?.name;
  try {
    for (const { name, query } of pending) {
      await api.request(endpoint(ref) + "/database/migrations", z.unknown(), {
        method: "POST",
        guard,
        body: { name, query },
      });
      lastApplied = name;
    }
    if (unapplied(plan, await history(api, ref), true).length) throw invalid("migration_incomplete");
    const [result] = await api.request(endpoint(ref) + "/database/query/read-only", smoke, {
      method: "POST",
      guard,
      body: {
        query: smokeQuery,
        parameters: [s.orgId, s.appId, appIssuer(api.env, s)],
        disable_statement_timeout: false,
      },
    });
    if (!result?.bound || !result.isolated || !result.registered) throw invalid("backend_smoke");
    return lastApplied;
  } catch (error) {
    if (error instanceof ProviderFailure && lastApplied) error.lastApplied = lastApplied;
    throw error;
  }
}

const branchName = (s: Scope, key: string) => "check-" + sha256(JSON.stringify([s.orgId, s.appId, key])).slice(0, 32);
async function disposable(api: SupabaseApi, ref: string, name: string, guard: Recheck, canStart: boolean) {
  const url = endpoint(ref) + "/branches";
  const list = await api.request(url, z.array(databaseBranch));
  const matches = list.filter((b) => b.name === name);
  if (matches.length > 1) throw declined();
  if (!matches.length && !canStart) throw new ProviderFailure("unknown", "branch_unconfirmed");
  const branch =
    matches[0] ??
    (await api.request(url, databaseBranch, {
      method: "POST",
      guard,
      body: { branch_name: name, with_data: false, persistent: false, is_default: false, secrets: {} },
    }));
  if (
    branch.name !== name ||
    branch.is_default ||
    branch.persistent ||
    branch.with_data ||
    branch.parent_project_ref !== ref ||
    branch.project_ref === ref
  )
    throw declined();
  if (["CREATING_PROJECT", "RUNNING_MIGRATIONS"].includes(branch.status)) throw waiting("preview_starting");
  return branch;
}
async function cleanup(api: SupabaseApi, ref: string, name: string, id: string) {
  const rows = await api.request(endpoint(ref) + "/branches", z.array(databaseBranch));
  const b = rows.find((row) => row.id === id);
  if (!b) return;
  if (
    b.is_default ||
    b.parent_project_ref !== ref ||
    b.project_ref === ref ||
    b.with_data ||
    b.persistent ||
    b.name !== name
  )
    throw declined();
  await api.request("/branches/" + b.id, z.unknown(), { method: "DELETE", guard: async () => {} });
}
function functionsFor(files: Files) {
  return Object.hasOwn(files, "app.yaml") ? (readManifest(files).functions ?? []) : [];
}
function backendSteps(api: SupabaseApi, s: Scope, files: Files) {
  return managedPlan(s, appIssuer(api.env, s), files);
}
export function supabaseProvider(
  config: SupabaseConfig,
  env: IssuerSettings,
  fetcher?: typeof fetch,
): DatabaseProvider {
  const api = new SupabaseApi(config, env, fetcher);
  return {
    async provision(scope, job, guard) {
      return api.allocate(
        scope,
        job.id,
        String(job.request.region),
        job.attempts === 1 || job.result.code === "backend_setup",
        guard,
      );
    },
    async test(input, guard) {
      const { projectId, files, key } = input;
      const steps = backendSteps(api, input, files);
      await api.existing(input, projectId);
      await guard();
      const name = branchName(input, key);
      const branch = await disposable(api, projectId, name, guard, input.canStart !== false);
      try {
        if (!["MIGRATIONS_PASSED", "FUNCTIONS_DEPLOYED"].includes(branch.status)) throw invalid("preview_failed");
        const proof = await applyOrdered(api, input, branch.project_ref, steps, false, guard);
        const functions = await prepareFunctions(api, input, branch.project_ref, files, functionsFor(files), guard);
        return { passed: true, proof: sha256(JSON.stringify([projectId, proof, input.revision, functions?.digest])) };
      } finally {
        await cleanup(api, projectId, name, branch.id).catch(() => {
          throw new ProviderFailure("unknown", "preview_cleanup");
        });
      }
    },
    async promote(s, input, guard) {
      const { projectId, files, previous, restore } = input;
      if (!compatibleHistory(migrationsOf(restore ? files : previous), migrationsOf(restore ? previous : files)))
        throw invalid("schema_incompatible");
      const plan = backendSteps(api, s, restore ? previous : files);
      await api.existing(s, projectId);
      await api.bind(s, projectId, guard);
      const lastApplied = await applyOrdered(api, s, projectId, plan, restore, guard);
      const functions = await prepareFunctions(api, s, projectId, files, functionsFor(files), guard, restore);
      return { compatible: true, lastApplied, functions };
    },
    invoke: (scope, target) => callFunction(api, scope, target),
    file: (scope, target, input) => personalFile(api, scope, target, input),
    async operation(s, input) {
      try {
        const { grant, projectId } = input;
        const token = await applicationAssertion(env, s, input.subject, input.releaseId, grant);
        return await api.request("/rest/v1/rpc/workspace_operation", z.record(z.string(), z.unknown()), {
          data: { ref: projectId, token },
          method: "POST",
          body: { payload: input.payload },
        });
      } catch (err) {
        if (err instanceof ForbiddenError || err instanceof ConflictError) throw err;
        throw new ConflictError("Managed database unavailable", "app_provider_unconfigured");
      }
    },
  };
}
