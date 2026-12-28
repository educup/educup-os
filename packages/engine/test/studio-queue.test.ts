import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { access, jobs } from "../src/studio/access";
import { decidePublication, releaseQueue, requestPublication } from "../src/studio/activation";
import { context, createProject, savePolicy, updateSettings } from "../src/studio/catalog";
import { editFiles, lifecycle, openDraft } from "../src/studio/drafts";
import { githubProvider } from "../src/studio/github";
import { noProviders, ProviderFailure, type Providers, zeroRates } from "../src/studio/providers";
import { claimStudioJob, workOnce } from "../src/studio/queue";
import { listWork, requestWork, retryWork } from "../src/studio/requests";
import { approveDraft, reviewDraft } from "../src/studio/review";
import { exchangeLaunch, launch, runtimeActor } from "../src/studio/runtime";
import {
  changeDomain,
  configureVariable,
  environmentKeys,
  functionBindings,
  listDomains,
} from "../src/studio/settings";
import { authorizeSpend, usage } from "../src/studio/usage";
import { projectFixture } from "./studio-fixture";

const config = {
  expected: 0,
  appLimit: 20,
  membersCreate: true,
  budgetCents: 100,
  review: true,
  automatic: false,
  region: "auto",
  installationId: null,
  repositoryOwner: null,
};
const env = { publicUrl: "https://chat.example.org", serviceOrigin: "https://apps.example.org" };
function pilot() {
  const ran: string[] = [],
    ledger: string[] = [],
    domains: string[] = [],
    provisioned = new Map<string, string>();
  let pending = false,
    refuse = false,
    lose = false;
  const profiles: Providers = {
    ...env,
    rates: { ...zeroRates, sandbox: 60 },
    source: {
      ...githubProvider({ appId: "1", privateKey: "unused" }, { apiUrl: "https://api.github.com", fetch }),
      async provision(_db, scope, installationId, owner, id, _files, guard) {
        await guard();
        if (!provisioned.has(id)) provisioned.set(id, scope.appId);
        if (lose) {
          lose = false;
          throw new ProviderFailure("unknown", "github_unreachable");
        }
        return {
          repoId: "123",
          repository: owner + "/app-" + scope.appId,
          installationId,
          branch: "main",
          gitSha: "1".repeat(40),
        };
      },
      async integrate(_db, _scope, _target, _files, _digest, guard) {
        await guard();
        return { gitSha: "3".repeat(40), pending, pull: 17 };
      },
    },
    sandbox: {
      async run(input, guard) {
        await guard();
        ran.push(input.key);
        return {
          session: "sandbox-" + input.draftId,
          code: 0,
          spentCents: 53,
          output: "log sls_dontcopythis\n" + "A".repeat(8600),
        };
      },
      async build() {
        throw new Error("unexpected build");
      },
    },
    hosting: {
      async deploy(scope, input, guard) {
        await guard();
        if (refuse) throw new ProviderFailure("failed", "deployment_failed");
        ledger.push(input.digest);
        return {
          deployment: input.key,
          origin: "https://" + scope.appId + ".apps.example.org",
          verified: true,
          digest: input.digest,
        };
      },
      async domain(scope, input, guard) {
        await guard();
        domains.push(input.action);
        return {
          state: input.action === "detach" ? "detached" : "active",
          target: scope.appId + ".apps.example.org",
          providerId: "custom",
        };
      },
    },
  };
  return {
    profiles,
    provisioned,
    ran,
    ledger,
    domains,
    fail: () => {
      refuse = true;
    },
    lose: () => {
      lose = true;
    },
    block: () => {
      pending = true;
    },
  };
}
test("two requests compete for one budget, with idempotent approval, bounded logs and an unknown interrupted command", async () => {
  const f = await projectFixture();
  try {
    const { admin, editor, db, appId, orgId } = f;
    const { profiles, ran } = pilot();
    const constrained = { monthlyLimitCents: 59, internalOnly: true };
    await expect(savePolicy(db, admin, config, constrained)).rejects.toThrow("host limit");
    await expect(savePolicy(db, editor, { ...config, budgetCents: 0 }, constrained)).rejects.toThrow();
    await savePolicy(db, admin, config);
    for (const audience of ["public", "hybrid"] as const) {
      await expect(
        createProject(db, admin, { ...f.project, appId: randomUUID(), audience }, undefined, constrained),
      ).rejects.toThrow("internal");
      await expect(updateSettings(db, admin, { ...f.settings, expected: 2, audience }, constrained)).rejects.toThrow(
        "internal",
      );
    }
    await expect(
      createProject(db, admin, { ...f.project, appId: randomUUID(), backend: "managed" }, undefined, constrained),
    ).rejects.toThrow("internal");
    await expect(
      updateSettings(db, admin, { ...f.settings, expected: 2, budgetCents: 60 }, constrained),
    ).rejects.toThrow("workspace limit");
    await updateSettings(db, admin, { ...f.settings, expected: 2, budgetCents: 100 });
    const { ref } = await f.open();
    const p = { ...ref, kind: "command" as const, argv: ["bun", "test"], key: randomUUID(), seconds: 20 };
    const one = await requestWork(db, editor, profiles, p);
    expect(one.state).toBe("approval");
    expect((await requestWork(db, editor, profiles, p)).jobId).toBe(one.jobId);
    await expect(requestWork(db, editor, profiles, { ...p, seconds: 15 })).rejects.toThrow();
    await requestWork(db, editor, profiles, { ...p, key: randomUUID() });
    const decisions = (await listWork(db, admin, { appId, offset: 0 })).items.map((j) => ({
      appId,
      jobId: j.jobId,
      approval: j.estimate ?? "",
      approve: true,
    }));
    expect(decisions).toHaveLength(2);
    const byPrefix = (actor: typeof editor, filter: string) => listWork(db, actor, { appId, offset: 0, filter });
    expect((await byPrefix(editor, one.jobId.slice(0, 12).toUpperCase())).items.map((j) => j.jobId)).toEqual([
      one.jobId,
    ]);
    expect((await byPrefix(editor, ref.expected.slice(0, 12))).items).toHaveLength(2);
    expect((await byPrefix(admin, ref.expected.slice(0, 12))).items).toHaveLength(0);
    expect((await byPrefix(admin, one.jobId)).items[0]?.revision).toBeUndefined();
    await expect(byPrefix(editor, "%")).rejects.toThrow();
    const first = decisions[0];
    if (!first) throw new Error("missing");
    await expect(authorizeSpend(db, editor, first)).rejects.toThrow();
    await expect(authorizeSpend(db, admin, { ...first, approval: "b".repeat(64) })).rejects.toThrow();
    await expect(authorizeSpend(db, admin, first, constrained)).rejects.toThrow("budget");
    const approved = await Promise.allSettled(decisions.map((d) => authorizeSpend(db, admin, d)));
    expect(approved.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect((await usage(db, admin, appId)).reserved).toBe(60);
    expect(await usage(db, admin, appId, { monthlyLimitCents: 75 })).toMatchObject({
      workspaceCap: 75,
      workspaceAlert: "near_limit",
      appAlert: "ok",
    });
    expect(await usage(db, admin, appId, { monthlyLimitCents: 60 })).toMatchObject({
      workspaceCap: 60,
      workspaceAlert: "limit",
    });
    const worked = await Promise.all([
      workOnce(db, profiles, { appId, orgId }),
      workOnce(db, profiles, { appId, orgId }),
    ]);
    expect(worked.find(Boolean)).toMatchObject({ state: "ready", spentCents: 53 });
    expect(ran).toHaveLength(1);
    expect(await usage(db, admin, appId)).toMatchObject({ app: 53, workspace: 53, reserved: 0 });
    const output = (await listWork(db, editor, { appId, offset: 0 })).items.find((j) => j.state === "ready")?.output;
    expect(output).toContain("log");
    expect(output).not.toContain("dontcopythis");
    expect(output?.length).toBeLessThanOrEqual(8192);
    await expect(listWork(db, f.viewer, { appId, offset: 0 })).rejects.toThrow();
    profiles.rates.sandbox = 0;
    const free = await requestWork(db, editor, profiles, { ...p, key: randomUUID() });
    const orphan = await claimStudioJob(db, { appId, orgId });
    expect(orphan?.id).toBe(free.jobId);
    await db
      .update(jobs)
      .set({ leaseUntil: new Date(0) })
      .where(eq(jobs.id, free.jobId));
    expect(await workOnce(db, profiles, { appId, orgId })).toBeUndefined();
    const [broken] = (await listWork(db, editor, { appId, jobId: free.jobId, offset: 0 })).items;
    expect(broken?.state).toBe("unknown");
    await expect(
      retryWork(db, editor, profiles, { appId, id: free.jobId, expected: broken?.retry ?? "" }),
    ).rejects.toThrow();
    expect(ran).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 20000);

for (const internalOnly of [false, true]) {
  test(`private repository provisioning reconciles retries and gates ${internalOnly ? "internal" : "hosted"} publication on a reviewed merge`, async () => {
    const f = await projectFixture();
    try {
      const { admin, editor, db, orgId } = f;
      const { profiles, lose, provisioned, ledger, fail } = pilot();
      await savePolicy(db, admin, { ...config, installationId: "3", repositoryOwner: "company" });
      const appId = randomUUID(),
        scope = { appId, orgId };
      const input = { ...f.project, appId };
      await createProject(db, editor, input);
      await createProject(db, editor, input);
      const ref = { appId, draftId: randomUUID(), title: "Feature" };
      const started = await openDraft(db, editor, ref);
      lose();
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "unknown" });
      const [job] = (await listWork(db, editor, { appId, offset: 0 })).items;
      if (!job?.retry) throw new Error("missing retry");
      await retryWork(db, editor, profiles, { appId, id: job.jobId, expected: job.retry });
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
      expect(provisioned.size).toBe(1);
      expect((await context(db, editor, appId)).source).toMatchObject({
        owned: true,
        setup: "connected",
        actions: false,
      });
      const draft = { draftId: ref.draftId, appId };
      const save = await editFiles(db, editor, {
        ...draft,
        expected: started.head,
        message: "New text",
        changes: [{ path: "web/title.txt", content: "V2" }],
      });
      const p = { ...draft, expected: save.head };
      await lifecycle(db, editor, { ...p, state: "submit" });
      expect((await reviewDraft(db, admin, p)).status).toBe("external");
      await requestWork(db, editor, profiles, { ...p, kind: "checks", key: randomUUID() });
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
      const report = await reviewDraft(db, admin, p);
      if (!("digest" in report) || !report.digest) throw new Error("missing digest");
      const decision = { ...p, main: report.currentMain, digest: report.digest };
      const merge = { ...decision, kind: "integrate" as const, key: randomUUID() };
      await expect(requestWork(db, editor, profiles, merge)).rejects.toThrow();
      await approveDraft(db, admin, decision);
      await requestWork(db, editor, profiles, merge);
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
      const { app } = await access(db, admin, appId);
      expect(app.source.gitSha).toBe("3".repeat(40));
      expect(app.head).not.toBe(started.head);
      expect(app.releaseId).toBeNull();
      expect(await context(db, editor, appId)).toMatchObject({ releaseStage: "accepted" });
      const limits = internalOnly ? { internalOnly: true } : {};
      const jobP = await requestPublication(
        db,
        editor,
        { appId, key: randomUUID(), version: app.head, expected: null },
        0,
        limits,
      );
      expect(await workOnce(db, profiles, scope)).toBeUndefined();
      expect(ledger).toHaveLength(0);
      const queue = await releaseQueue(db, admin, appId);
      const digest = queue.jobs.find((j) => j.jobId === jobP.jobId)?.approval ?? "";
      if (internalOnly) {
        await expect(decidePublication(db, admin, appId, jobP.jobId, digest, true)).rejects.toThrow(
          "Release inputs changed",
        );
        await expect(
          decidePublication(db, admin, appId, jobP.jobId, "a".repeat(64), true, false, limits),
        ).rejects.toThrow();
        expect((await access(db, admin, appId)).app.releaseId).toBeNull();
        const result = await decidePublication(db, admin, appId, jobP.jobId, digest, true, false, limits);
        expect(result.state).toBe("ready");
        if (!result.releaseId) throw new Error("Missing internal release receipt");
        expect((await access(db, admin, appId)).app.releaseId).toBe(result.releaseId);
        expect(await context(db, editor, appId)).toMatchObject({ releaseStage: "live" });
        expect(await workOnce(db, profiles, scope)).toBeUndefined();
        expect(ledger).toHaveLength(0);
        return;
      }
      await decidePublication(db, admin, appId, jobP.jobId, digest, true);
      const published = await workOnce(db, profiles, scope);
      expect(published?.state).toBe("ready");
      const releaseId = published?.releaseId ?? null;
      expect(releaseId).toBeTruthy();
      expect(ledger).toHaveLength(1);
      fail();
      const again = await requestPublication(db, admin, {
        appId,
        key: randomUUID(),
        version: app.head,
        expected: releaseId,
      });
      const confirm = (await releaseQueue(db, admin, appId)).jobs.find((j) => j.jobId === again.jobId)?.approval ?? "";
      await decidePublication(db, admin, appId, again.jobId, confirm, true);
      expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "failed", code: "deployment_failed" });
      expect((await access(db, admin, appId)).app.releaseId).toBe(releaseId);
    } finally {
      await f.close();
    }
  }, 20000);
}

test("domain verification requests both DNS proofs and detaching invalidates a launched session immediately", async () => {
  const f = await projectFixture();
  try {
    const { admin, db, appId, orgId, viewer } = f;
    const scope = { appId, orgId };
    const { profiles, domains } = pilot();
    const releaseId = await f.publish(await f.accept(await f.open()));
    const h = "custom.customer.example.org";
    const change = (action: "add" | "verify" | "detach") =>
      changeDomain(db, admin, profiles, { action, hostname: h, key: randomUUID(), appId });
    await expect(
      changeDomain(db, viewer, profiles, { action: "add", hostname: h, key: randomUUID(), appId }),
    ).rejects.toThrow();
    await expect(
      changeDomain(db, admin, profiles, { action: "add", hostname: "apps.example.org", key: randomUUID(), appId }),
    ).rejects.toThrow();
    const row = await change("add");
    if (!("records" in row)) throw new Error("No instructions");
    profiles.dns = { txt: async () => [], cname: async () => [appId + ".apps.example.org"] };
    await change("verify");
    expect(await workOnce(db, profiles, scope)).toMatchObject({ code: "domain_txt_required" });
    expect(domains).toHaveLength(0);
    profiles.dns.txt = async () => [row.records[0]?.value ?? ""];
    await change("verify");
    expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
    const origin = "https://" + h;
    const started = await launch(db, viewer, profiles, { appId, releaseId, origin, embedded: false });
    const { token } = await exchangeLaunch(db, profiles, origin, {
      ...scope,
      environment: "production",
      code: started.code,
    });
    expect((await runtimeActor(db, profiles, scope, token, origin)).userId).toBe(viewer.userId);
    await change("detach");
    await expect(runtimeActor(db, profiles, scope, token, origin)).rejects.toThrow();
    expect(await workOnce(db, profiles, scope)).toMatchObject({ state: "ready" });
    expect((await listDomains(db, admin, profiles, appId)).custom).toEqual([]);
    expect(domains).toEqual(["connect", "detach"]);
  } finally {
    await f.close();
  }
}, 20000);
test("server function bindings are encrypted, version checked, restricted and isolated from draft values", async () => {
  const f = await projectFixture();
  try {
    const { db, admin, appId, orgId } = f;
    const profiles = { ...noProviders, keyWrappers: [f.keyWrapper] };
    const p = {
      appId,
      environment: "production" as const,
      name: "BACKEND_PASSWORD",
      expected: 0,
      value: "synthetic-value",
    };
    await expect(configureVariable(db, f.editor, profiles, p)).rejects.toThrow();
    await expect(configureVariable(db, admin, profiles, { ...p, name: "VITE_KEY" })).rejects.toThrow();
    await configureVariable(db, admin, profiles, p);
    await expect(configureVariable(db, admin, profiles, p)).rejects.toThrow();
    const list = await environmentKeys(db, admin, appId);
    expect(list.length).toBe(1);
    expect(JSON.stringify(list)).not.toContain(p.value);
    const [stored] = await db.select().from(schema.studioSecrets);
    expect(stored?.encrypted).not.toContain(p.value);
    const scope = { appId, orgId };
    await expect(functionBindings(db, profiles, scope, "draft", [p.name])).rejects.toThrow();
    expect(await functionBindings(db, profiles, scope, "production", [p.name])).toEqual({ [p.name]: p.value });
    await configureVariable(db, admin, profiles, { ...p, environment: "draft", value: "test" });
    expect(await functionBindings(db, profiles, scope, "draft", [p.name])).toEqual({ [p.name]: "test" });
    await configureVariable(db, admin, profiles, { ...p, expected: 1, value: null });
    await expect(functionBindings(db, profiles, scope, "production", [p.name])).rejects.toThrow();
  } finally {
    await f.close();
  }
});
