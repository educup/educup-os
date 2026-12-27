import { expect, test } from "bun:test";
import { join } from "node:path";
import { contracts } from "../scripts/studio-contracts";
import { readManifest } from "../src/studio/manifest";
import { starter } from "../src/studio/starters";

test("the public app manifest and runtime protocol follow the shipped validators", async () => {
  for (const [name, value] of Object.entries(contracts())) {
    const file = Bun.file(join(import.meta.dir, "../../../docs/workspace-apps", name));
    expect(await file.json()).toEqual(JSON.parse(JSON.stringify(value)));
  }
  const fixture = readManifest(starter("Time off", "Example", "leave"));
  expect(fixture.version).toBe(1);
  expect(fixture.tools.filter((t) => t.enabled).map((t) => t.id)).toContain("request_leave");
});
