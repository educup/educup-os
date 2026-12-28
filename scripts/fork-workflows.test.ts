import { expect, test } from "bun:test";
import { confirmTesting } from "../.github/scripts/educup-testflight.mjs";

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
  expect(checked).toEqual(expect.arrayContaining(["android.yml", "ios.yml", "mobile.yml", "ci.yml"]));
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

test("Play submits one signed bundle only to internal and EducUp Team after approval", async () => {
  const { jobs } = await workflow("fork-app-release.yml");
  const play = jobs.play;
  expect(play).toMatchObject({
    environment: "release",
    concurrency: "educup-play-testing",
    needs: "android",
    if: "needs.android.outputs.store_signed == 'true'",
  });
  const steps = play.steps ?? [];
  expect(steps[0]?.env?.ENABLED).toContain("vars.EDUCUP_UPLOAD_PLAY_INTERNAL");
  expect(steps[0]?.run).toContain('[[ "$ENABLED" == true && "$PACKAGE" == io.educup.os && -n "$PLAY_JSON" ]]');
  const uploads = steps.filter((s) => s.uses?.startsWith("r0adkll/upload-google-play@"));
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toMatchObject({
    with: {
      tracks: "internal,EducUp Team",
      status: "completed",
      changesNotSentForReview: "false",
      releaseFiles: "bundle/*.aab",
      mappingFile: expect.stringContaining("steps.mapping.outputs.file"),
    },
  });
  expect(uploads[0]).not.toHaveProperty("with.track");
});

test("Wear follows successful phone testing on the two dedicated test tracks", async () => {
  const { wear } = (await workflow("fork-app-release.yml")).jobs;
  expect(wear.needs).toEqual(["verify", "android", "play", "recover_wear"]);
  expect(wear.if).not.toContain("EDUCUP_WEAR_RELEASE_SHA");
  expect(wear.if).toContain("needs.verify.outputs.desktop_only != 'true'");
  expect(wear.if).toContain("needs.android.outputs.package_name == 'io.educup.os'");
  expect(wear.if).toContain("needs.play.result == 'success'");
  expect(wear).toMatchObject({ environment: "release", concurrency: "educup-play-testing" });
  const steps = wear.steps ?? [];
  expect(steps.filter((s) => s.uses?.startsWith("r0adkll/upload-google-play@"))).toMatchObject([
    {
      with: {
        packageName: "io.educup.os",
        tracks: "wear:internal,wear:EducUp Team",
        releaseFiles: "wear.aab",
        status: "completed",
        changesNotSentForReview: "false",
      },
    },
  ]);
  expect(steps[0]).toMatchObject({
    with: { ref: "${{ needs.recover_wear.outputs.sha || needs.verify.outputs.sha }}" },
  });
  const build = steps.find((step) => step.env?.WEAR_RUN);
  expect(build?.env?.WEAR_RUN).toBe("${{ needs.recover_wear.outputs.sha && '23' || github.run_number }}");
  expect(build?.run).toContain("$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager");
  expect(build?.run).toContain("1500000000 + WEAR_RUN");
  const gate = steps.find((s) => s.env?.PHONE_CODE)?.run;
  if (!gate) throw new Error("Missing Wear release guard");
  const check = (version: string, code: string, track = "wear:EducUp Team", run = "20") =>
    Bun.spawnSync(["bash", "-ec", gate.replace("apps/mobile/versions.json", '<<< "$VERSION"')], {
      env: {
        ...process.env,
        ENABLED: "true",
        CLOSED_TRACK: track,
        PHONE_CODE: code,
        GITHUB_RUN_NUMBER: run,
        VERSION: JSON.stringify({ android: version }),
      },
    }).exitCode;
  expect(check("0.9.24", "20")).toBe(0);
  expect(check("0.9.23", "20")).not.toBe(0);
  expect(check("0.9.24", "19")).not.toBe(0);
  expect(check("0.9.24", "1500000000")).not.toBe(0);
  expect(check("0.9.24", "20", "production")).not.toBe(0);
  expect(check("0.9.24", "20", undefined, "600000001")).not.toBe(0);
});

test("mobile recovery pins the original release and isolates each retry", async () => {
  const { jobs } = await workflow("fork-app-release.yml");
  const recovery = jobs.recover_wear;
  expect(recovery.if).toContain("github.ref == 'refs/heads/next'");
  expect(recovery.if).toContain("inputs.retry_wear_23");
  expect(jobs.verify.if).toContain("github.event_name == 'workflow_run'");
  const check = recovery.steps?.[0];
  expect(check?.run).toContain('wear" and .conclusion == "failure"');
  expect(check?.run).toContain('play" and .conclusion == "success"');
  const ios = (await workflow("fork-ios.yml")).jobs.build;
  expect(ios.if).toContain("!inputs.recover_testflight_23 || github.ref == 'refs/heads/next'");
  expect(ios.steps?.[0]).toMatchObject({ with: { ref: expect.stringContaining(check?.env?.SHA ?? "missing") } });
  expect(ios.steps?.find((s) => s.env?.IOS_BUILD_NUMBER)?.env?.IOS_BUILD_NUMBER).toContain("&& '23'");
  const script = ios.steps?.find((s) => s.run?.includes("xcodebuild archive"))?.run ?? "";
  const [archive, exportStep] = script.split("xcodebuild -exportArchive");
  expect(archive).toContain("CODE_SIGNING_ALLOWED=NO");
  expect(archive?.split("xcodebuild archive")[1]?.split(">")[0]).not.toContain("allowProvisioningUpdates");
  expect(exportStep).toContain("auth[@]");
});

test("TestFlight verification is separate from building and can use only the protected fork environment", async () => {
  const { status, build } = (await workflow("fork-ios.yml")).jobs;
  expect(status).toMatchObject({ environment: { name: "release", deployment: false }, "cache-mode": "none" });
  expect(status.if).toContain("github.ref == 'refs/heads/next'");
  expect(status.if).toContain("github.event_name == 'workflow_dispatch'");
  expect(build.if).toContain("!inputs.status_build");
  const expression = (value: string) => `\${{ ${value} }}`;
  expect(status.steps?.find((step) => step.env?.TESTFLIGHT_RELEASE)?.env).toMatchObject({
    TESTFLIGHT_RELEASE: expression("inputs.status_build"),
    ASC_API_KEY_ID: expression("secrets.EDUCUP_ASC_API_KEY_ID"),
    ASC_API_ISSUER_ID: expression("secrets.EDUCUP_ASC_API_ISSUER_ID"),
    ASC_API_KEY_P8: expression("secrets.EDUCUP_ASC_API_KEY_P8"),
  });
});

test("a TestFlight receipt must match the app, iOS version, build and its own internal testing state", async () => {
  const app = { id: "123", attributes: { bundleId: "io.educup.os" } };
  const version = { type: "preReleaseVersions", id: "ios", attributes: { platform: "IOS", version: "1.2.3" } };
  const detail = { type: "buildBetaDetails", id: "current", attributes: { internalBuildState: "IN_BETA_TESTING" } };
  const attrs = { buildAudienceType: "APP_STORE_ELIGIBLE", processingState: "VALID", expired: false, version: "42" };
  const build = {
    attributes: attrs,
    relationships: {
      preReleaseVersion: { data: { type: version.type, id: version.id } },
      buildBetaDetail: { data: { type: detail.type, id: detail.id } },
    },
  };
  const result = { data: [build], included: [version, { ...detail, id: "other" }, detail] };
  const requests: URL[] = [];
  const read = async (path: string) => {
    const url = new URL(path, "https://example.com");
    requests.push(url);
    if (url.pathname === "/v1/apps") return { data: [app] };
    if (url.pathname === "/v1/builds") return result;
    throw new Error("Unexpected resource");
  };
  const check = () => confirmTesting(read, "1.2.3+42");
  await expect(confirmTesting(read, "1.2.3+42&limit=9")).rejects.toThrow("version+build");
  expect(requests).toHaveLength(0);
  await expect(check()).resolves.toContain("IN_BETA_TESTING");
  expect(requests).toHaveLength(2);
  expect(requests[0].searchParams.get("filter[bundleId]")).toBe(app.attributes.bundleId);
  expect(Object.fromEntries(requests[1].searchParams)).toMatchObject({
    "filter[app]": app.id,
    "filter[version]": "42",
    "filter[preReleaseVersion.version]": "1.2.3",
    "filter[preReleaseVersion.platform]": "IOS",
  });
  for (const state of ["READY_FOR_BETA_TESTING", "MISSING_EXPORT_COMPLIANCE", "PROCESSING"]) {
    detail.attributes.internalBuildState = state;
    await expect(check()).rejects.toThrow(state);
  }
  detail.attributes.internalBuildState = "IN_BETA_TESTING";
  attrs.expired = true;
  await expect(check()).rejects.toThrow("expired");
  attrs.expired = false;
  attrs.processingState = "INVALID";
  await expect(check()).rejects.toThrow("INVALID");
  attrs.processingState = "VALID";
  version.attributes.version = "1.2.2";
  await expect(check()).rejects.toThrow("requested iOS version");
  result.data.push(build);
  await expect(check()).rejects.toThrow("one matching");
  app.attributes.bundleId = "com.example.different";
  await expect(check()).rejects.toThrow("identify");
});

test("iOS requires a stable runner default and a device SDK of at least 27 before export", async () => {
  const { build } = (await workflow("fork-ios.yml")).jobs;
  expect(build).toMatchObject({ "runs-on": expect.stringContaining("vars.EDUCUP_IOS_RUNNER || 'xcode-27'") });
  const verify = build.steps?.find((step) => step.run?.includes("xcode-select"))?.run ?? "";
  const archive = build.steps?.find((step) => step.run?.includes("xcodebuild archive"))?.run ?? "";
  const check = archive.slice(archive.indexOf("app=("), archive.indexOf("printf"));
  expect(check).toContain("DTSDKName");
  expect(archive.indexOf("DTSDKName")).toBeLessThan(archive.indexOf("xcodebuild -exportArchive"));

  const run = (script: string, env: Record<string, string>) =>
    Bun.spawnSync(["bash", "-eo", "pipefail", "-c", script], { env: { ...process.env, ...env } }).exitCode;
  const preflight = (app: string, version: string, sdk: string) =>
    run(
      `xcode-select() { echo /Applications/Xcode.app/Contents/Developer; }
       realpath() { echo "/Applications/$APP.app/Contents/Developer"; }
       xcodebuild() { echo "Xcode $VERSION"; }
       xcrun() { echo "$SDK"; }
       ${verify}`,
      { APP: app, VERSION: version, SDK: sdk, GITHUB_ENV: "/dev/null" },
    );
  expect(preflight("Xcode_27.1", "27.1", "27.1")).toBe(0);
  expect(preflight("Xcode_27.3_Release_Candidate", "27.3", "27.3")).toBe(1);
  expect(preflight("Xcode_26.6", "26.6", "27")).toBe(1);
  expect(preflight("Xcode_27", "27", "26.5")).toBe(1);
  const archived = (sdk: string) => run(`plutil() { echo "$SDK"; }\n${check}`, { SDK: sdk });
  expect(archived("iphoneos27.0")).toBe(0);
  expect(archived("iphoneos26.5")).toBe(1);
  expect(archived("iphonesimulator27.1")).toBe(1);
});
