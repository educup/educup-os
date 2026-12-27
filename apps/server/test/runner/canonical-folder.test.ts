import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareWorkspace } from "../../runner/daemon";
import { agentWorkspace, isInside } from "../../runner/paths";

test("a workspace reached through a Windows short name contains its real agent folder only", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "long temporary workspace "));
  try {
    // The volume may have short names disabled. The hosted Windows image also uses an alias in TEMP.
    const alias =
      process.platform === "win32"
        ? spawnSync("cmd.exe", ["/d", "/c", 'for %I in ("%CD%") do @echo %~fsI'], {
            cwd: temp,
            encoding: "utf8",
            windowsVerbatimArguments: true,
          }).stdout.trim()
        : temp;
    expect(path.isAbsolute(alias)).toBe(true);
    const root = prepareWorkspace(path.join(alias, "agents"));
    const agent = await agentWorkspace(root, { id: randomUUID(), handle: "helper" });
    expect(root).toBe(await realpath(path.join(temp, "agents")));
    expect(path.dirname(agent)).toBe(root);
    expect(isInside(root, path.join(`${root}-other`, "helper"))).toBe(false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
