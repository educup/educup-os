// Compile this probe with the runner's compiler. Source-mode tests alone cannot check these APIs.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processStartedAt } from "../apps/server/runner/exec";
import { currentProcess, selfCommand } from "../apps/server/runner/launch";
import { searchFiles } from "../apps/server/runner/search";

assert.deepEqual(selfCommand(currentProcess()), [process.execPath]);
const temp = mkdtempSync(join(tmpdir(), "aot-search-"));
try {
  // Windows TEMP can use an 8.3 alias. Resolve it just as the runner does before its exact-path checks.
  const root = await realpath(temp);
  writeFileSync(join(root, "sample.txt"), "synthetic");
  const { hits } = await searchFiles({
    root,
    start: { abs: root, rel: "." },
    pattern: "synthetic",
    maxResults: 4,
    contextLines: 0,
  });
  assert.deepEqual(hits, [{ path: "./sample.txt", line: 1, text: "synthetic" }]);
  if (process.platform === "win32") {
    const started = await processStartedAt(process.pid);
    assert(started && Math.abs(Date.now() - started) < 60000, "Windows process time via FFI");
  } else {
    let output = "";
    const child = Bun.spawn(["/bin/sh", "-c", "test -t 1 && echo terminal-ok"], {
      terminal: {
        data(_, data) {
          output += new TextDecoder().decode(data);
        },
      },
    });
    try {
      assert.equal(await child.exited, 0);
      for (let i = 0; i < 50 && !output.includes("terminal-ok"); i++) await Bun.sleep(10);
      assert.match(output, /terminal-ok/);
    } finally {
      child.terminal?.close();
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
console.log("Compiled runner paths, worker search and native process checks passed");
