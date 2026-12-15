import { describe, expect, test } from "bun:test";
import { planTypecheckWorkers, runTypecheckPool, sortPackagesForSchedule } from "./ci-typecheck";

describe("ci-typecheck", () => {
  test("splits available cores between package concurrency and tsgo GOMAXPROCS without oversubscription", () => {
    expect(planTypecheckWorkers(1)).toEqual({ concurrency: 1, gomaxprocs: 1 });
    expect(planTypecheckWorkers(2)).toEqual({ concurrency: 1, gomaxprocs: 2 });
    expect(planTypecheckWorkers(4)).toEqual({ concurrency: 2, gomaxprocs: 2 });
    expect(planTypecheckWorkers(8)).toEqual({ concurrency: 4, gomaxprocs: 2 });
    expect(planTypecheckWorkers(16)).toEqual({ concurrency: 4, gomaxprocs: 4 });
    expect(planTypecheckWorkers(4, 1)).toEqual({ concurrency: 1, gomaxprocs: 4 });
    expect(planTypecheckWorkers(4, 4)).toEqual({ concurrency: 4, gomaxprocs: 1 });
  });

  test("schedules heaviest packages first and sorts the rest alphabetically", () => {
    expect(
      sortPackagesForSchedule(["packages/ui", "apps/server", "packages/adapters", "apps/web", "packages/engine"]),
    ).toEqual(["apps/web", "apps/server", "packages/engine", "packages/adapters", "packages/ui"]);
  });

  test("runs up to concurrency packages at once and returns results sorted by package dir", async () => {
    let active = 0;
    let peak = 0;
    const started: string[] = [];
    const results = await runTypecheckPool(
      ["packages/b", "apps/web", "packages/a", "apps/server", "packages/c"],
      2,
      async (dir) => {
        started.push(dir);
        active += 1;
        peak = Math.max(peak, active);
        await Bun.sleep(15);
        active -= 1;
        return { dir, seconds: 1, exitCode: 0, output: "" };
      },
    );
    expect(peak).toBe(2);
    expect(started.slice(0, 2)).toEqual(["apps/web", "apps/server"]);
    expect(results.map((r) => r.dir)).toEqual(["apps/server", "apps/web", "packages/a", "packages/b", "packages/c"]);
  });
});
