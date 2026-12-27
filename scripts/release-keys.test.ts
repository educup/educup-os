import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FOLDER = join(import.meta.dir, "../.github/workflows");
type Step = { name?: string; run?: string };
type Job = {
  uses?: string;
  secrets?: unknown;
  environment?: string | { name?: string };
  "cache-mode"?: string;
  steps?: Step[];
};
type Workflow = { jobs: Record<string, Job>; "cache-mode"?: string };
const environmentOf = ({ environment }: Job) =>
  (typeof environment === "string" ? environment : environment?.name) ?? "";
const read = (file: string) => Bun.YAML.parse(readFileSync(join(FOLDER, file), "utf8")) as Workflow;
const stepNamed = (workflow: Workflow, name: string) => {
  const step = Object.values(workflow.jobs)
    .flatMap((job) => job.steps ?? [])
    .find((s) => s.name === name);
  if (!step?.run) throw new Error(`No step "${name}"`);
  return step.run;
};

/** Whether anything in it reads a secret besides the run's own token, by name, by index or all of them at once. */
function readsSecrets(value: unknown): boolean {
  if (typeof value === "string") {
    return [...value.matchAll(/\$\{\{.*?\}\}/gs)].some(([expression]) =>
      /(?<![\w.'"-])secrets\b/i.test(expression.replace(/\bsecrets\.GITHUB_TOKEN\b/g, "")),
    );
  }
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, v]) => (key === "secrets" && v === "inherit") || readsSecrets(v));
}

/** `chrome-web-store`, `release`, or `release` for a release and `test-build`, which has no key, for a test build. */
const KEEPS_KEYS = /^(chrome-web-store|release|\$\{\{ .+ && 'release' \|\| 'test-build' \}\})$/;

// EducUp signs in the callee's environment. The caller may only forward these named keys to its local workflow.
// The other three jobs use operational credentials that cannot sign an installer.
function outsideAllowedJob(file: string, id: string, job: Job): boolean {
  const target = `${file}:${id}`;
  if (KEEPS_KEYS.test(environmentOf(job))) return false;
  if (target === "fork-android.yml:build" || target === "fork-ios.yml:build") {
    const condition = idForMobile(file);
    return environmentOf(job) !== `\${{ ${condition} && 'release' || 'app-test' }}`;
  }
  if (file === "fork-app-release.yml" && (id === "android" || id === "ios")) {
    const { secrets, ...rest } = job;
    const names =
      id === "android"
        ? [
            "EDUCUP_ANDROID_KEYSTORE_BASE64",
            "EDUCUP_ANDROID_KEYSTORE_PASSWORD",
            "EDUCUP_ANDROID_KEY_ALIAS",
            "EDUCUP_ANDROID_KEY_PASSWORD",
            "EDUCUP_GOOGLE_SERVICES_JSON_BASE64",
          ]
        : ["EDUCUP_APPLE_TEAM_ID", "EDUCUP_ASC_API_KEY_ID", "EDUCUP_ASC_API_ISSUER_ID", "EDUCUP_ASC_API_KEY_P8"];
    const allowed = Object.fromEntries(names.map((name) => [name, `\${{ secrets.${name} }}`]));
    return job.uses !== `./.github/workflows/fork-${id}.yml` || readsSecrets(rest) || !Bun.deepEquals(secrets, allowed);
  }
  const names =
    target === "fork-deploy.yml:deploy" && environmentOf(job) === "production"
      ? ["DEPLOY_SSH_KEY", "DEPLOY_KNOWN_HOSTS"]
      : target === "fork-sync.yml:sync"
        ? ["FORK_SYNC_TOKEN"]
        : target === "mobile.yml:build"
          ? ["EXPO_TOKEN"]
          : [];
  let value = JSON.stringify(job);
  for (const name of names) value = value.replaceAll(`\${{ secrets.${name} }}`, "");
  return readsSecrets(JSON.parse(value));
}

function idForMobile(file: string) {
  return file === "fork-ios.yml" ? "(inputs.release_ref || inputs.recover_testflight_23)" : "inputs.release_ref";
}

function outsideAnEnvironment({ jobs, ...rest }: Workflow, file = ""): string[] {
  const loose = Object.entries(jobs).filter(([id, job]) => {
    return readsSecrets(job) && outsideAllowedJob(file, id, job);
  });
  return [...(readsSecrets(rest) ? ["(whole workflow)"] : []), ...loose.map(([id]) => id)];
}

describe("the release jobs read their keys from the release environment", () => {
  for (const file of readdirSync(FOLDER)) {
    test(file, () => expect(outsideAnEnvironment(read(file), file)).toEqual([]));
  }

  test("an extra release key in an operational job or a reusable workflow call is refused", () => {
    for (const [file, id] of [
      ["fork-sync.yml", "sync"],
      ["fork-deploy.yml", "deploy"],
      ["mobile.yml", "build"],
      ["fork-app-release.yml", "ios"],
      ["fork-app-release.yml", "android"],
    ] as const) {
      const workflow = read(file);
      const job = workflow.jobs[id];
      if (!job) throw new Error(`Missing ${file}:${id}`);
      job.steps = [...(job.steps ?? []), { run: "${{ secrets.EDUCUP_ANDROID_KEY_PASSWORD }}" }];
      expect(outsideAnEnvironment(workflow, file)).toEqual([id]);
    }
  });

  const expression = (inner: string) => `\${{ ${inner} }}`;
  test("a job that reads a key without naming it is found", () => {
    const job = (key: string, environment?: Job["environment"]) => ({ environment, steps: [{ env: { KEY: key } }] });
    const workflow = {
      env: { KEY: expression("secrets.ASC_API_KEY_P8") },
      jobs: {
        none: job(expression("secrets.ASC_API_KEY_P8")),
        other: job(expression("secrets.ASC_API_KEY_P8"), "test-build"),
        empty: job(expression("secrets.ASC_API_KEY_P8"), { name: expression("inputs.a && 'release' || ''") }),
        index: job(expression("inputs.a && secrets['ASC_API_KEY_P8']")),
        all: job(expression("toJSON(secrets)")),
        calls: { secrets: "inherit" },
        token: job(expression("secrets.GITHUB_TOKEN")),
        needs: job(expression("needs.secrets.result")),
        release: job(expression("secrets.ASC_API_KEY_P8"), { name: "release" }),
        either: job(expression("secrets.ASC_API_KEY_P8"), {
          name: expression("inputs.a && 'release' || 'test-build'"),
        }),
      },
    };
    expect(outsideAnEnvironment(workflow as unknown as Workflow)).toEqual([
      "(whole workflow)",
      ...["none", "other", "empty", "index", "all", "calls"],
    ]);
  });
});

describe("a job of the release environment uses nothing from Actions' cache", () => {
  for (const file of readdirSync(FOLDER)) {
    const workflow = read(file);
    const jobs = Object.entries(workflow.jobs).filter(([, job]) => /\brelease\b/.test(environmentOf(job)));
    if (!jobs.length) continue;
    test(file, () => {
      const modes = jobs.map(([id, job]) => [id, job["cache-mode"] ?? workflow["cache-mode"]]);
      expect(modes).toEqual(jobs.map(([id]) => [id, "none"]));
    });
  }
});

describe("a release on a ref the environment refuses says where one may run", () => {
  const cases: Record<string, string[]> = {
    "desktop.yml": ["refs/heads/main", "refs/heads/release/desktop-1.2.3"],
    "android.yml": ["refs/heads/main", "refs/heads/release/phone-1.2.3"],
    "ios.yml": ["refs/heads/main", "refs/heads/release/phone-1.2.3"],
  };
  const refs = [...new Set(Object.values(cases).flat()), "refs/heads/feat/a", "refs/tags/main", "refs/heads/main-2"];
  for (const [file, allowed] of Object.entries(cases)) {
    test(file, () => {
      const script = stepNamed(read(file), "This ref may use the release keys");
      for (const ref of refs) {
        const run = Bun.spawnSync(["bash", "-e", "-c", script], { env: { ...process.env, GITHUB_REF: ref } });
        expect([ref, run.exitCode]).toEqual([ref, allowed.includes(ref) ? 0 : 1]);
        if (run.exitCode) expect(run.stdout.toString()).toContain("::error::The release keys are given only on main");
      }
    });
  }
});

test("a desktop release branch is compared with the branch main, not with a tag named origin/main", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-branch-"));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd: dir });
    if (run.exitCode) throw new Error(run.stderr.toString());
  };
  try {
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "main");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    writeFileSync(join(dir, "other.txt"), "not on main");
    git("add", "other.txt");
    git("commit", "-q", "-m", "other");
    git("tag", "origin/main");
    const run = Bun.spawnSync(
      ["bash", "-eo", "pipefail", "-c", stepNamed(read("desktop.yml"), "Bump the version, commit and tag")],
      {
        cwd: dir,
        env: { ...process.env, HAS_KEY: "true", RELEASE: "fix", GITHUB_REF: "refs/heads/release/desktop-1.2.3" },
      },
    );
    expect(run.stdout.toString()).toContain("nothing else. Not so: other.txt");
    expect(run.exitCode).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("nothing is published that another updater key signed", () => {
  const minisign = (keyId: string) =>
    btoa(`untrusted comment: a\n${Buffer.concat([Buffer.from(`Ed${keyId}`), Buffer.alloc(32)]).toString("base64")}\n`);
  for (const [file, folder] of [
    ["desktop.yml", "out"],
    ["ci.yml", "native"],
  ] as const) {
    test(file, () => {
      const dir = mkdtempSync(join(tmpdir(), "updater-key-"));
      try {
        const app = join(dir, "apps/desktop/src-tauri");
        mkdirSync(app, { recursive: true });
        mkdirSync(join(dir, folder));
        writeFileSync(
          join(app, "tauri.conf.json"),
          JSON.stringify({ plugins: { updater: { pubkey: minisign("12345678") } } }),
        );
        const exitWith = (keyId: string) => {
          writeFileSync(join(dir, folder, "b.sig"), minisign(keyId));
          return Bun.spawnSync(
            ["bash", "-eo", "pipefail", "-c", stepNamed(read(file), "Signed with the key the apps carry")],
            { cwd: dir, env: { ...process.env, GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir } },
          ).exitCode;
        };
        writeFileSync(join(dir, folder, "a.sig"), minisign("12345678"));
        expect(exitWith("12345678")).toBe(0);
        expect(exitWith("87654321")).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
