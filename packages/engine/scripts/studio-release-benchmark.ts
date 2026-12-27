/** End-to-end local pilot. No external providers, workspace login or customer data. */
import { randomUUID } from "node:crypto";
import { decidePublication, releaseQueue, requestPublication } from "../src/studio/activation";
import { describeRuntime, exchangeLaunch, launch, runtimeActor } from "../src/studio/runtime";
import { starter } from "../src/studio/starters";
import { projectFixture } from "../test/studio-fixture";

const n = Number(process.argv[2] ?? 20);
if (!Number.isInteger(n) || n < 1 || n > 100) throw Error("Supply 1–100 runs");
const samples = new Map<string, number[]>();
async function timed<T>(name: string, fn: () => Promise<T>) {
  const begin = performance.now();
  const r = await fn();
  const log = samples.get(name) ?? [];
  log.push(Math.round((performance.now() - begin) * 100) / 100);
  samples.set(name, log);
  return r;
}
const fixture = starter("Inventory", "Sample", "leave");
const f = await projectFixture("leave");
try {
  const { appId, orgId, db, admin, viewer } = f;
  let active: string | null = null;
  const origin = "https://team.example.org",
    env = { publicUrl: origin };
  async function publish(version: string, target?: string) {
    const request = { appId, version, key: randomUUID(), expected: active, target };
    const action = target ? "rollback" : "promote";
    const job = await timed(action + "Request", () => requestPublication(db, admin, request));
    const pending = await releaseQueue(db, admin, appId);
    const proof = pending.jobs.find((j) => j.jobId === job.jobId)?.approval;
    if (!proof || pending.active !== active) throw Error("Missing review or premature activation");
    const receipt = await timed(action + "Activation", () =>
      decidePublication(db, admin, appId, job.jobId, proof, true),
    );
    const releaseId = receipt.releaseId;
    if (!releaseId || releaseId === active) throw Error("Missing activation");
    active = releaseId;
    await timed("memberOpen", async () => {
      const { code } = await launch(db, viewer, env, { origin, appId, releaseId, embedded: true });
      const h = await exchangeLaunch(db, env, origin, { appId, orgId, code, environment: "production" }, viewer);
      const caller = await runtimeActor(db, env, { appId, orgId }, h.token, origin, viewer);
      const app = await describeRuntime(db, caller, appId, true);
      if (app.version !== version || app.releaseId !== releaseId || !app.bundle?.files[app.bundle.entry])
        throw Error("Unexpected served asset");
    });
    return releaseId;
  }
  const first = await f.accept(await f.open());
  const initial = await publish(first);
  const second = await f.accept(await f.edit(await f.open(), "web/version.txt", "Second"));
  if (first === second) throw Error("The fixture must produce two distinct versions");
  samples.clear();
  for (let i = 0; i < n; i++) {
    await publish(second);
    await publish(first, initial);
  }
  const stats = Object.fromEntries(
    [...samples].map(([k, values]) => {
      const sorted = values.slice().sort((a, b) => a - b);
      return [
        k,
        {
          p50: sorted[Math.ceil(values.length * 0.5) - 1],
          p95: sorted[Math.ceil(values.length * 0.95) - 1],
          count: values.length,
          samples: values,
        },
      ];
    }),
  );
  console.log(
    JSON.stringify({
      runtime: Bun.version,
      n,
      fileCount: Object.keys(fixture).length,
      bytes: Object.values(fixture).reduce((t, v) => t + Buffer.byteLength(v), 0),
      stats,
    }),
  );
} finally {
  await f.close();
}
