import { expect, test } from "bun:test";

interface WorkflowStep {
  env?: Record<string, string>;
  run?: string;
  uses?: string;
}

interface Workflow {
  env?: Record<string, string>;
  jobs: Record<
    string,
    { env?: Record<string, string>; if?: string; needs?: string | string[]; steps?: WorkflowStep[] }
  >;
}

const workflows = new URL("../.github/workflows/", import.meta.url);

async function workflow(file: string) {
  return Bun.YAML.parse(await Bun.file(new URL(file, workflows)).text()) as Workflow;
}

test("every workflow that invokes Expo or EAS disables CLI analytics", async () => {
  const disabled = { EXPO_NO_TELEMETRY: "1", DISABLE_EAS_ANALYTICS: "1" };
  const checked: string[] = [];
  for await (const file of new Bun.Glob("*.{yml,yaml}").scan(workflows.pathname)) {
    const { env, jobs } = await workflow(file);
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        const command = /(?:^|[\s;&|])(?:expo|eas)\s+[a-z][\w:-]*/m;
        if (!command.test(step.run ?? "") && !step.uses?.startsWith("expo/expo-github-action@")) continue;
        for (const [name, value] of Object.entries(disabled)) {
          expect(env?.[name], `${file}: top-level env must set ${name} to "${value}"`).toBe(value);
        }
        expect({ ...env, ...job.env, ...step.env }, `${file}:${jobName}`).toMatchObject(disabled);
        checked.push(file);
      }
    }
  }
  expect(checked).toEqual(expect.arrayContaining(["android.yml", "ios.yml", "phone.yml", "mobile.yml", "ci.yml"]));
});

test("the fork cannot publish to the upstream image registry", async () => {
  const upstream = await workflow("ci.yml");
  const fork = await workflow("fork-images.yml");
  expect(upstream.jobs.build?.if).toMatch(/github\.repository == 'agentes-chat\/agentes-chat' &&/);
  expect(upstream.jobs.publish?.needs).toBe("build");
  expect(upstream.jobs.publish?.if).toContain("needs.build.result == 'success'");
  expect(fork.jobs.build?.if).toContain("github.repository_id == '1489106687'");
  expect(fork.env).toMatchObject({
    APP_IMAGE: "ghcr.io/educup/agentes",
    BACKUP_IMAGE: "ghcr.io/educup/agentes-backup",
  });
});

test("upstream's model catalog bot runs only in the upstream repository", async () => {
  const catalog = await workflow("model-catalog.yml");
  expect(catalog.jobs.models?.if).toBe("github.repository == 'agentes-chat/agentes-chat'");
});

test("CI preserves required check name, fork cache scoping, and backend-only package boundaries", async () => {
  const ci = await workflow("ci.yml");
  expect((ci.jobs.done as { name?: string }).name).toBe("CI result");

  // Compose job reads fork-app / fork-backup caches on educup/educup-os and never writes cache-to on PRs.
  const composeSteps = ci.jobs.compose?.steps ?? [];
  const buildSteps = composeSteps.filter((s) => s.uses?.startsWith("docker/build-push-action@"));
  expect(buildSteps).toHaveLength(2);
  for (const step of buildSteps) {
    const withArgs = (step as { with?: Record<string, string> }).with ?? {};
    expect(withArgs["cache-from"]).toContain("github.repository_id == '1489106687'");
    expect(withArgs["cache-to"]).toContain("github.event_name == 'push'");
  }

  // Only `check` writes the Bun cache; fan-out jobs restore read-only to avoid cache write thrashing.
  const checkUses = (ci.jobs.check?.steps ?? []).map((s) => s.uses ?? "");
  expect(checkUses.some((u) => u.startsWith("actions/cache@"))).toBe(true);
  for (const jobId of [
    "web-checks",
    "test-backend",
    "test-web",
    "geometry",
    "test-apps",
    "test-desktop-rust",
    "isolation-root",
  ]) {
    const uses = (ci.jobs[jobId]?.steps ?? []).map((s) => s.uses ?? "");
    const bunCaches = uses.filter((u) => u.startsWith("actions/cache"));
    expect(
      bunCaches.some((u) => u.startsWith("actions/cache/restore@")),
      `${jobId} must restore Bun cache read-only`,
    ).toBe(true);
  }

  // `web-checks` stays wired into every release/build/done gate that previously waited on `check`.
  for (const gate of ["done", "build", "release-install", "release-native"]) {
    const needs = ci.jobs[gate]?.needs;
    expect(Array.isArray(needs) && needs.includes("web-checks"), `${gate} must depend on web-checks`).toBe(true);
  }

  // Packages excluded from `shared` must never be depended on by client apps or shared UI/client/adapters packages.
  const clientWorkspaces = [
    "apps/web",
    "apps/mobile",
    "apps/desktop",
    "apps/browser-extension",
    "packages/ui",
    "packages/client",
    "packages/adapters",
  ];
  const backendOnly = ["@agenteschat/engine", "@agenteschat/modules"];
  const root = new URL("../", import.meta.url);
  for (const dir of clientWorkspaces) {
    const pkg = (await Bun.file(new URL(`${dir}/package.json`, root)).json()) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const deps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ]);
    for (const pkgName of backendOnly) {
      expect(deps.has(pkgName), `${dir} must not depend on backend-only package ${pkgName}`).toBe(false);
    }
  }
});

test("only an explicit desktop-only release can publish with Android skipped", async () => {
  const { jobs } = await workflow("fork-app-release.yml");
  const verify = jobs.verify.steps?.find((step) => step.env?.DESKTOP_ONLY_TAG);
  expect(verify?.env?.DESKTOP_ONLY_TAG).toContain("vars.EDUCUP_DESKTOP_ONLY_TAG");
  expect(verify?.run).toContain('[[ "$TAG" == "$DESKTOP_ONLY_TAG" ]]');
  for (const job of [jobs.android, jobs.ios]) {
    expect(job.if).toBe("needs.verify.outputs.desktop_only != 'true'");
  }
  expect(jobs.play.needs).toBe("android");
  expect(jobs.publish.if).toContain("needs.verify.result == 'success' && !cancelled()");
  expect(jobs.publish.if).toContain("needs.desktop.result == 'success'");
  expect(jobs.publish.if).toContain("!contains(needs.verify.outputs.tag, '-mobile.')");
  expect(jobs.publish.if).toContain("needs.android.result == 'success' ||");
  expect(jobs.publish.if).toContain("needs.verify.outputs.desktop_only == 'true' && needs.android.result == 'skipped'");
});
