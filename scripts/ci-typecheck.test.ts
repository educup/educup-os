import { describe, expect, test } from "bun:test";
import { runTypecheckPool, sortPackagesForSchedule } from "./ci-typecheck";

describe("ci-typecheck", () => {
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
