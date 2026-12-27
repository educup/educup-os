/** Offline only. Write a new keyring for WORKSPACE_APPS_ISSUER_KEYS, optionally retaining the
 * previous verification keys. Deliberately never print the JSON or pass it as an argument. */
import { readFile, writeFile } from "node:fs/promises";
import { rotateIssuer } from "../packages/engine/src/studio/issuer";

const [output, current] = process.argv.slice(2);
if (!output) throw Error("Expected a new output path and optionally a previous keyring path");
const next = await rotateIssuer(current ? await readFile(current, "utf8") : undefined);
await writeFile(output, JSON.stringify(next) + "\n", { mode: 0o600, flag: "wx" });
console.log("Created signing key", next.active.kid, "with", next.previous.length, "prior verification keys");
