import { expect, test } from "bun:test";
import { compileArgs, targetOf } from "./compile-aot";

test("each runner target pins an archive and a binary", () => {
  const platforms = ["linux-x64-baseline", "windows-x64-baseline", "darwin-arm64", "darwin-x64"];
  for (const platform of platforms) {
    const { integrity, digest } = targetOf(`bun-${platform}`);
    expect(Buffer.from(integrity, "base64")).toHaveLength(64);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
  }
  expect(() => targetOf("bun-linux-arm64")).toThrow();
  expect(() => targetOf("constructor")).toThrow();
});
test("only the server embeds the disk root and adds the watchdog", () => {
  const args = compileArgs("/path with spaces", "server", "out");
  expect(args).toContain('AGENTES_IMAGE_ROOT:"/path with spaces"');
  expect(args).toContain("apps/server/src/freeze-watch-worker.ts");
  expect(compileArgs("/app", "runner", "out")).toEqual([
    "apps/server/runner/main.ts",
    "--define",
    "AGENTES_AOT:true",
    "--outfile",
    "out",
  ]);
  expect(() => compileArgs("/app", "unknown", "out")).toThrow();
});
