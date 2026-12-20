import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { newer, verifyRelease } from "../../runner/managed-update";

test("a signed binary is bound to its version, platform and content", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "pem", type: "spki" }).toString();
  const data = Buffer.from("sample");
  const digest = createHash("sha256").update(data).digest("hex");
  const signature = sign(null, Buffer.from(["educup-runner", "1.2.3", "linux-x64", digest].join("\n")), privateKey);
  verifyRelease("1.2.3", "linux-x64", data, signature, key);
  expect(() => verifyRelease("1.2.4", "linux-x64", data, signature, key)).toThrow();
  expect(() => verifyRelease("1.2.3", "win32-x64", data, signature, key)).toThrow();
  expect(() => verifyRelease("1.2.3", "linux-x64", Buffer.from("other"), signature, key)).toThrow();
  expect(() => verifyRelease("1.2.3", "linux-x64", data, signature)).toThrow();
});
test("only JIT can migrate at the same version", () => {
  expect(newer("0.14.0", "0.14.0", false)).toBe(true);
  expect(newer("0.14.0", "0.14.0", true)).toBe(false);
  expect(newer("0.9.0", "0.14.0", false)).toBe(false);
  expect(newer("../0.15.0", "0.14.0", false)).toBe(false);
  expect(newer("0.15.0", "0.14.0", true)).toBe(true);
});
