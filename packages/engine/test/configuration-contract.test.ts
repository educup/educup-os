import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { contracts, directory } from "../scripts/configuration-contract";
import {
  compatibility,
  configManifest,
  configPackage,
  decodeBase64,
  hashBytes,
  packageContents,
  parseManifest,
  readPackage,
  requirementsFor,
  semanticHash,
} from "../src/configuration/contract";

const digest = "sha256:" + "a".repeat(64);
const skill = { kind: "skill" as const, id: "handbook", digest };
const manifest = { schemaVersion: "1.0", mode: "snapshot", baseRevision: 0, revision: "tree-1", resources: [skill] };
const remote = {
  kind: "mcp-server",
  id: "records",
  transport: "streamable-http",
  url: "https://example.org/tools",
  authentication: { type: "oauth" },
};
const local = {
  kind: "mcp-server",
  id: "local",
  command: "calendar",
  transport: "stdio",
  args: ["serve"],
  platforms: ["linux"],
  environment: { CALENDAR_KEY: { source: "local-environment", name: "CALENDAR_KEY" } },
};
const bundle = (files: unknown[]) => readPackage(Buffer.from(JSON.stringify({ files })));
describe("configuration sources v1", () => {
  test("the published resource and bundle shapes accept an independent publisher", () => {
    expect(z.toJSONSchema(configManifest)).toHaveProperty("properties");
    expect(z.toJSONSchema(configPackage)).toHaveProperty("properties");
    expect(
      parseManifest({
        ...manifest,
        resources: [skill, remote, local, { kind: "instructions", id: "brief", execution: "any", digest }],
      }).resources,
    ).toHaveLength(4);
    expect(
      parseManifest({ ...manifest, mode: "delta", resources: [], removals: [{ kind: skill.kind, id: skill.id }] }).mode,
    ).toBe("delta");
    expect(semanticHash({ z: 1, x: ["ab"] })).toBe(semanticHash({ x: ["ab"], z: 1 }));
    expect(semanticHash({ ...manifest, baseRevision: 1 })).not.toBe(semanticHash(manifest));
  });
  test("the source owns content only and a publisher cannot select an owner, grant, token or machine", () => {
    for (const bad of [
      { ...manifest, schemaVersion: "2" },
      { ...manifest, ownerUserId: "publisher" },
      { ...manifest, resources: [{ ...skill, enabled: true }] },
      { ...manifest, resources: [{ ...skill, requires: { machineId: "chosen" } }] },
      { ...manifest, resources: [skill, skill] },
      { ...manifest, mode: "delta", removals: [{ id: "handbook", kind: "skill" }] },
      { ...manifest, removals: [] },
      { ...manifest, resources: [{ ...remote, url: "https://example.org/tools?secret=value" }] },
      { ...manifest, resources: [{ ...remote, url: "https://127.0.0.1/mcp" }] },
      { ...manifest, resources: [{ ...local, environment: { TOKEN: "inline" } }] },
      { ...manifest, resources: [{ ...local, args: ["--password"] }] },
    ])
      expect(() => parseManifest(bad)).toThrow();
  });
  test("only explicit endpoint alternatives, never a duplicated or implicit fallback", () => {
    const option = {
      name: "cloud",
      endpoint: { transport: remote.transport, url: remote.url, authentication: remote.authentication },
    };
    const choose = (endpoints: unknown[]) =>
      parseManifest({ ...manifest, resources: [{ kind: "mcp-server", id: "service", endpoints }] });
    expect(choose([option])).toBeTruthy();
    expect(() => choose([option, option])).toThrow();
  });
  test("UTF-8 content and frontmatter combine the declared requirements without executing files", () => {
    const file = {
      path: "SKILL.md",
      content:
        "---\nname: demo\ndescription: Example\nmetadata:\n  execution: local\n  requires-cli: one, two\n  platforms: macos linux\n---\nGuía",
    };
    const pack = bundle([file, { path: "scripts/check.sh", content: "exit 1" }]);
    const parsed = packageContents(pack, "skill");
    expect(parsed.name).toBe("demo");
    expect(parsed.body).toBe("Guía");
    expect(requirementsFor(skill, parsed.metadata)).toEqual({
      execution: "local",
      requires: { platforms: ["macos", "linux"], cli: ["one", "two"] },
    });
    expect(requirementsFor({ ...skill, requires: { cli: ["three"] } }, parsed.metadata).requires).toEqual({
      platforms: ["macos", "linux"],
      cli: ["three"],
    });
    expect(() => packageContents(pack, "instructions")).toThrow();
    expect(() => packageContents(bundle([{ path: "SKILL.md", content: "No fields" }]), "skill")).toThrow();
  });
  test("uploads validate paths, content, duplicate keys and canonical encoding before use", () => {
    const file = { path: "a.txt", content: "test" };
    for (const path of ["../a", "/a", ".settings/config", "a/b.zip", "a.exe:info", "CON", "a\\b", "x//a", "file.key"])
      expect(() => bundle([{ ...file, path }])).toThrow();
    for (const second of ["a.txt", "a.txt/b", "A.txt", "0.txt"])
      expect(() => bundle([file, { ...file, path: second }])).toThrow();
    expect(() => bundle([{ ...file, content: "password=" + "test".repeat(7) }])).toThrow();
    expect(() => readPackage(Buffer.from('{"files":[],"files":[{"path":"a","content":"b"}]}'))).toThrow();
    expect(() => decodeBase64("A===")).toThrow();
    expect(() => decodeBase64("noncanonical!")).toThrow();
    expect(() => bundle([{ path: "a.sh", base64: "YWJj" }])).toThrow();
    expect(bundle([{ path: "image.png", base64: "YWJj" }]).files).toHaveLength(1);
    expect(packageContents(bundle([{ path: "INSTRUCTIONS.md", content: "Direct." }]), "instructions").body).toBe(
      "Direct.",
    );
  });
  test("requirements are conjunctive, alternatives stay explicit and missing capabilities fail closed", () => {
    const needs = requirementsFor(
      {
        ...skill,
        execution: "local",
        requires: {
          platforms: ["linux", "macos"],
          anyOf: [{ cli: ["calendar"] }, { mcp: ["records"], tools: ["records.list"] }],
        },
      },
      {},
    );
    expect(compatibility(needs, { local: false })).toBe("incompatible");
    expect(compatibility(needs, { local: true })).toBe("unknown");
    expect(compatibility(needs, { local: true, online: false })).toBe("offline");
    const ctx = {
      local: true,
      online: true,
      platform: "linux",
      cli: new Set<string>(),
      mcp: new Set(["records"]),
      tools: new Set<string>(),
    };
    expect(compatibility(needs, ctx)).toBe("missing-dependency");
    ctx.tools.add("records.list");
    expect(compatibility(needs, ctx)).toBe("available");
    expect(compatibility(needs, { ...ctx, platform: "windows" })).toBe("incompatible");
    ctx.mcp.clear();
    ctx.cli.add("calendar");
    expect(compatibility(needs, ctx)).toBe("available");
    expect(
      compatibility(
        { execution: "remote", requires: { mcp: ["records"] } },
        { local: false, mcp: new Set(["records"]) },
      ),
    ).toBe("available");
  });
});

test("every checked-in schema matches the live validator and the runnable package", async () => {
  const generated = contracts();
  for (const [name, shape] of Object.entries(generated))
    expect(await Bun.file(directory + "/" + name).json()).toEqual(shape);
  const sample = await Bun.file(directory + "/examples/skill.bundle").bytes();
  const manifest = parseManifest(await Bun.file(directory + "/examples/manifest.json").json());
  expect(manifest.resources[0]).toMatchObject({ digest: hashBytes(sample) });
  expect(packageContents(readPackage(sample), "skill").name).toBe("weekly-notes");
  const paths = generated["openapi.json"].paths;
  expect(Object.values(paths).flatMap((o) => Object.keys(o))).toHaveLength(26);
  expect(paths["/{id}/apply"]?.post).toMatchObject({ security: [{ Publisher: [] }] });
  expect(paths["/{id}/review"]?.post).toMatchObject({ security: [{ OwnerSession: [] }] });
});
