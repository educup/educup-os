import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The windows' build refuses code that uses shared words it doesn't carry (vite-shared-strings.ts). Only the
// installers build it otherwise, so a group missing after a change elsewhere would first show in a release.
test("the windows' app builds: every shared group its code uses is in it", async () => {
  const out = mkdtempSync(join(tmpdir(), "desktop-windows-"));
  try {
    const build = Bun.spawn([process.execPath, "run", "build", "--mode", "educup", "--outDir", out, "--emptyOutDir"], {
      cwd: join(import.meta.dir, ".."),
      stdout: "ignore",
      stderr: "pipe",
    });
    const said = await new Response(build.stderr).text();
    expect({ code: await build.exited, said: /Include the shared .*/.exec(said)?.[0] }).toEqual({
      code: 0,
      said: undefined,
    });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);
