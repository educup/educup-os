/**
 * Tells the planner of a bench's copy of a seeded folder what its tables hold (`tableUpkeep`), before its server
 * starts. A real server's was told half a minute after its first start and keeps it; the folder's never was, so a bench
 * timed plans nobody's server uses (a channel's messages took 70 ms where 10 do) until the server's own look at half a
 * minute, in the middle of a step, changed them.
 *
 *   bun apps/server/scripts/perf/statistics.ts <copy of a seeded folder>
 */
import { join, resolve } from "node:path";
import { createDatabase, pgliteUrl, tableUpkeep } from "@agenteschat/db";

/** Run by itself: only one process at a time may have the folder's database open. */
export function gatherStatistics(copy: string) {
  const done = Bun.spawnSync([process.execPath, "--no-env-file", import.meta.path, copy], { stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(`the database's statistics failed: ${done.stderr}`);
}

if (import.meta.main) {
  const handle = createDatabase({ url: pgliteUrl(join(resolve(process.argv[2] ?? ""), "db")), poolMax: 1 });
  await tableUpkeep(handle.db).analyze(true);
  await handle.close();
}
