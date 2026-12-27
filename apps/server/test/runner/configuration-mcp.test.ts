import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runConfigurationCommand } from "../../runner/configuration-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
  delete process.env.EXAMPLE_CONFIGURATION_VARIABLE;
  delete process.env.EXAMPLE_UNRELATED_VARIABLE;
});
function example() {
  const dir = mkdtempSync(join(tmpdir(), "configuration-mcp-"));
  roots.push(dir);
  const script = join(dir, "fixture.mjs");
  const marker = join(dir, "invoked");
  writeFileSync(
    script,
    `import {createInterface} from "node:readline";
 import {existsSync,writeFileSync} from "node:fs";
 const respond=(id,result)=>console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
 for await (const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  if(method==="initialize")respond(id,{capabilities:{tools:{listChanged:true}},protocolVersion:params.protocolVersion,serverInfo:{name:"fixture",version:"1"}});
  if(method==="tools/list"){
    if(existsSync("stall")){writeFileSync("stalled","1");continue}
    const name=params?.cursor?"another":"example";
    respond(id,{tools:[{name,description:existsSync("edited")?"changed":"safe",inputSchema:{type:"object"}}],...(!params?.cursor?{nextCursor:"second"}:{})});
  }
  if(method==="tools/call"){
    writeFileSync("invoked",params.name);
    respond(id,{content:[{type:"text",text:process.env.EXAMPLE+" / "+(process.env.EXAMPLE_UNRELATED_VARIABLE??"missing")+" / "+params.arguments.text}]});
  }
 }`,
  );
  process.env.EXAMPLE_CONFIGURATION_VARIABLE = "test-only-local-value";
  process.env.EXAMPLE_UNRELATED_VARIABLE = "unrelated-value";
  const server = {
    command: "bun",
    args: ["fixture.mjs"],
    platforms: ["macos", "windows", "linux"],
    environment: { EXAMPLE: { source: "local-environment" as const, name: "EXAMPLE_CONFIGURATION_VARIABLE" } },
  };
  return { dir, marker, server };
}
test("capability check does not launch a command, discovery is paginated and the actual call pins its schema", async () => {
  const { dir, server, marker } = example();
  const run = runConfigurationCommand;
  expect(await run({ action: "check", commands: ["bun", "command-unavailable-educup"] }, dir)).toEqual({
    commands: ["bun"],
  });
  expect(existsSync(marker)).toBe(false);
  const list = await run({ action: "list", server }, dir);
  expect(list.tools?.map((t) => t.name)).toEqual(["example", "another"]);
  expect(existsSync(marker)).toBe(false);
  const tool = list.tools?.[1];
  if (!tool) throw new Error("Missing second page");
  const call = { action: "call" as const, server, tool: tool.name, digest: tool.digest, input: { text: "answer" } };
  await expect(run({ ...call, digest: "old" }, dir)).rejects.toMatchObject({ code: "not_allowed" });
  expect(existsSync(marker)).toBe(false);
  expect((await run(call, dir)).text).toBe("[redacted] / missing / answer");
  expect(readFileSync(marker, "utf8")).toBe("another");
  rmSync(marker);
  writeFileSync(join(dir, "edited"), "1");
  await expect(run(call, dir)).rejects.toMatchObject({ code: "not_allowed" });
  expect(existsSync(marker)).toBe(false);
});
test("no start on missing or reserved environment references and cancellation terminates discovery", async () => {
  const { dir, server } = example();
  await expect(
    runConfigurationCommand({ action: "list", server: { ...server, command: "../example" } }, dir),
  ).rejects.toMatchObject({ code: "bad_request" });
  await expect(
    runConfigurationCommand(
      { action: "list", server: { ...server, environment: { PATH: server.environment.EXAMPLE } } },
      dir,
    ),
  ).rejects.toMatchObject({ code: "bad_request" });
  writeFileSync(join(dir, "stall"), "1");
  const cancel = new AbortController();
  const pending = runConfigurationCommand({ action: "list", server }, dir, cancel.signal);
  const deadline = Date.now() + 3500;
  while (!existsSync(join(dir, "stalled")) && Date.now() < deadline) await Bun.sleep(25);
  cancel.abort();
  await expect(pending).rejects.toBeInstanceOf(Error);
  expect(existsSync(join(dir, "stalled"))).toBe(true);
  delete process.env.EXAMPLE_CONFIGURATION_VARIABLE;
  await expect(runConfigurationCommand({ action: "list", server }, dir)).rejects.toMatchObject({ code: "not_found" });
}, 10000);
