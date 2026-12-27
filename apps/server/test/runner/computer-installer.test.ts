import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUNNER_RELEASE, RUNNER_TARGETS } from "@agenteschat/adapters/machine-protocol";
import { installerScript, personalConnect, verifiedDigests } from "../../runner/computer-installer";
import { tempDir } from "./helpers";

const bytes = Buffer.from("#!/bin/sh\necho test\n");
const sha256 = createHash("sha256").update(bytes).digest("hex");
function fixture() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ type: "spki", format: "pem" }).toString();
  const targets = Object.fromEntries(
    RUNNER_TARGETS.map((target) => {
      const signature = sign(
        null,
        Buffer.from(["educup-runner", RUNNER_RELEASE, target, sha256].join("\n")),
        privateKey,
      ).toString("base64");
      return [target, { signature, sha256 }];
    }),
  );
  return { key, raw: { version: RUNNER_RELEASE, targets } };
}

test("installer only accepts complete signed releases for this version and each matching OS", () => {
  const { key, raw } = fixture();
  expect(verifiedDigests(raw, key)["linux-x64"]).toBe(sha256);
  expect(() => verifiedDigests(raw)).toThrow();
  expect(() => verifiedDigests({ ...raw, version: "0.0.1" }, key)).toThrow();
  expect(() => verifiedDigests({ ...raw, targets: {} }, key)).toThrow();
  const win = installerScript(verifiedDigests(raw, key), true);
  expect(win).toContain("Get-FileHash");
  expect(win).toContain("EducUpOS\\bin");
  expect(win).toContain("educup-os-win32-x64.exe");
  expect(win).not.toContain("RunAs");
  const link = personalConnect("https://os.educup.io", "ABCD-EFGH", true);
  expect(link).toContain("EducUpOS\\bin\\educup-os.exe");
  expect(() => personalConnect("https://os.educup.io", "ABC';test", false)).toThrow();
  const foreign = raw.targets["darwin-x64"];
  if (!foreign) throw new Error("Missing test signature");
  raw.targets["linux-x64"] = foreign;
  expect(() => verifiedDigests(raw, key)).toThrow();
});

test.skipIf(process.platform === "win32")(
  "the POSIX installer verifies before replacing files, is repeatable and preserves unrelated commands",
  () => {
    const root = tempDir("install-test-");
    const dir = join(root, ".local", "bin");
    const exe = join(dir, "educup-os");
    const { key, raw } = fixture();
    const script = installerScript(verifiedDigests(raw, key), false);
    const write = (name: string, content: string | Buffer) => writeFileSync(join(root, name), content, { mode: 0o700 });
    const run = () =>
      Bun.spawnSync(["/bin/sh", join(root, "installer")], {
        env: { PATH: root + ":/usr/bin:/bin", HOME: root },
        cwd: root,
      });
    try {
      write("installer", script);
      write("id", "#!/bin/sh\necho 1000\n");
      write("uname", '#!/bin/sh\nif [ "$1" = -s ]; then echo Linux; else echo x86_64; fi\n');
      write("curl", '#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncp "$HOME/download" "$2"\n');
      mkdirSync(dir, { recursive: true });
      write("download", bytes);
      writeFileSync(exe, "some other program");
      expect(run().exitCode).not.toBe(0);
      expect(readFileSync(exe, "utf8")).toBe("some other program");
      rmSync(exe);
      expect(run().exitCode).toBe(0);
      expect(run().exitCode).toBe(0);
      expect(readFileSync(exe)).toEqual(bytes);
      const prior = "an earlier release";
      writeFileSync(join(dir, ".educup-os-installed"), createHash("sha256").update(prior).digest("hex"));
      writeFileSync(exe, prior);
      write("download", "incomplete");
      expect(run().exitCode).not.toBe(0);
      expect(readFileSync(exe, "utf8")).toBe(prior);
      write("download", bytes);
      expect(run().exitCode).toBe(0);
      expect(readFileSync(exe)).toEqual(bytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
