/** Run offline on reviewed fork-runner artifacts from the release commit. Never pass private key material in argv. */
import { createHash, sign } from "node:crypto";
import { linkSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifyRelease } from "../apps/server/runner/managed-update";
import { RUNNER_RELEASE, RUNNER_TARGETS } from "../packages/adapters/src/machine-protocol";

const [input, output, keyFile] = process.argv.slice(2);
if (!input || !output || !keyFile)
  throw Error("Expected artifact directory, empty output directory and private key path");
const key = readFileSync(keyFile);
const targets: Record<string, { sha256: string; signature: string }> = {};
for (const target of RUNNER_TARGETS) {
  const name = `runner-${target}`;
  const file = join(input, name, target === "win32-x64" ? `${name}.exe` : name);
  const bytes = readFileSync(file);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const sig = sign(null, Buffer.from(["educup-runner", RUNNER_RELEASE, target, digest].join("\n")), key);
  verifyRelease(RUNNER_RELEASE, target, bytes, sig);
  writeFileSync(join(output, name), bytes, { flag: "wx" });
  writeFileSync(join(output, `${name}.sig`), sig, { flag: "wx" });
  const alias = "educup-os-" + target + (target === "win32-x64" ? ".exe" : "");
  linkSync(join(output, name), join(output, alias));
  linkSync(join(output, name + ".sig"), join(output, alias + ".sig"));
  targets[target] = { sha256: digest, signature: sig.toString("base64") };
  console.log(RUNNER_RELEASE, target, digest);
}
writeFileSync(join(output, "educup-os.json"), JSON.stringify({ version: RUNNER_RELEASE, targets }) + "\n", {
  flag: "wx",
});
