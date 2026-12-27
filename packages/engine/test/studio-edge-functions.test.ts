import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ForbiddenError, ValidationError } from "../src/errors";
import { callFunction, generateFunction, prepareFunctions } from "../src/studio/edge-functions";
import { functionPlan } from "../src/studio/expressions";
import { appIssuer, publicSigningKeys, rotateIssuer } from "../src/studio/issuer";
import { SupabaseApi } from "../src/studio/supabase-api";

const files = {
  "functions/report.json": JSON.stringify({
    output: {
      total: { op: "sum", args: [{ field: "days" }] },
      display: { op: "join", args: [{ value: "Balance " }, { field: "label" }] },
      duration: { op: "days", args: [{ field: "start" }, { field: "end" }] },
      selected: { op: "if", args: [{ field: "confirmed" }, { value: "yes" }, { value: "no" }] },
    },
  }),
};
const names = ["report"];
test("build checks the bounded expression grammar without loading application JavaScript", () => {
  expect(() => functionPlan(["report", "report"], files)).toThrow();
  expect(() => functionPlan(["unknown"], files)).toThrow();
  for (const value of [
    "",
    "export default alert(1)",
    '{"output":{}}',
    JSON.stringify({ output: { z: { op: "ratio", args: [{ value: 1 }] } } }),
    JSON.stringify({ output: { z: { op: "script", args: [{ value: ":)" }] } } }),
  ]) {
    expect(() => functionPlan(names, { "functions/report.json": value })).toThrow();
  }
});
test("the exact generated function checks its issuer, scope, release body and project, uses no project key and can resume a deployment", async () => {
  const env = { publicUrl: "https://os.example.org", signingKeys: JSON.stringify(await rotateIssuer()) };
  const s = { orgId: randomUUID(), appId: randomUUID() };
  const ref = "a".repeat(20);
  const bundle = generateFunction(s, appIssuer(env, s), functionPlan(names, files));
  const provider = "https://" + ref + ".supabase.co";
  const id = randomUUID(),
    accessToken = randomUUID();
  let deployments = 0;
  let active = false,
    simulateEdit = false;
  const key = "sb_publishable_" + randomUUID().replaceAll("-", "");
  // Exercise the generated source with WebCrypto and jose. Replace only Deno.serve, local
  // package resolution and the network JWKS source for this offline test.
  const source = bundle.source
    .replace(/^import.*\n/, "")
    .replace(
      'const keys=createRemoteJWKSet(new URL(issuer+"/.well-known/jwks.json"));',
      "const keys=createLocalJWKSet(" + JSON.stringify(publicSigningKeys(env)) + ");",
    );
  const fixture =
    "import {jwtVerify,createLocalJWKSet} from " +
    JSON.stringify(import.meta.resolve("jose")) +
    "; export let receive; const Deno={serve(fn){receive=fn},env:{get(k){if(k!=='SUPABASE_URL')throw Error();return " +
    JSON.stringify(provider) +
    "}}};\n" +
    source;
  const mod = await import("data:text/javascript;base64," + Buffer.from(fixture).toString("base64"));
  const receive = mod.receive as (r: Request) => Promise<Response>;
  expect((await receive(new Request(provider, { method: "POST" }))).status).toBe(403);
  const service = async (input: string, init: RequestInit) => {
    const u = new URL(input);
    const role = new Headers(init.headers).get("authorization");
    if (u.hostname === "api.supabase.com") {
      expect(role).toBe("Bearer " + accessToken);
      if (u.pathname.endsWith("/api-keys"))
        return Response.json([{ type: "publishable", name: "default", api_key: key }]);
      const deployed = { id, slug: bundle.slug, status: "ACTIVE", version: 1, verify_jwt: false };
      if (u.pathname.endsWith("/functions")) return Response.json(active ? [deployed] : []);
      expect(u.pathname).toEndWith("/functions/deploy");
      expect(u.searchParams.get("slug")).toBe(bundle.slug);
      const body = init.body as FormData;
      expect(JSON.parse(String(body.get("metadata")))).toMatchObject({
        verify_jwt: false,
        entrypoint_path: "index.js",
      });
      expect(await (body.get("file") as Blob).text()).toBe(bundle.source);
      deployments++;
      active = true;
      return Response.json(deployed, { status: 201 });
    }
    expect(u.origin).toBe(provider);
    expect(role).not.toContain(accessToken);
    expect(u.pathname).toBe("/functions/v1/" + bundle.slug);
    return receive(new Request(input, { ...init, body: simulateEdit ? "{}" : init.body }));
  };
  const api = new SupabaseApi(
    { organization: "example", accessToken, regions: ["us-east-1"] },
    env,
    service as unknown as typeof fetch,
  );
  const guard = async () => {};
  await expect(prepareFunctions(api, s, ref, files, names, guard, true)).rejects.toThrow("function_unavailable");
  const receipt = await prepareFunctions(api, s, ref, files, names, guard);
  if (!receipt) throw Error("No function deployed");
  expect((await prepareFunctions(api, s, ref, files, names, guard, true))?.id).toBe(id);
  expect(deployments).toBe(1);
  const args = { days: [1, 2, 4], start: "2026-04-29", end: "2026-05-02", confirmed: true, label: "sample" };
  const target = { receipt, releaseId: randomUUID(), projectId: ref, subject: randomUUID(), name: "report", args };
  expect(await callFunction(api, s, target)).toEqual({
    total: 7,
    duration: 3,
    selected: "yes",
    display: "Balance sample",
  });
  await expect(callFunction(api, s, { ...target, args: {} })).rejects.toBeInstanceOf(ValidationError);
  await expect(callFunction(api, { ...s, appId: randomUUID() }, target)).rejects.toBeInstanceOf(ForbiddenError);
  await expect(callFunction(api, s, { ...target, name: "disabled" })).rejects.toBeInstanceOf(ForbiddenError);
  simulateEdit = true;
  await expect(callFunction(api, s, target)).rejects.toBeInstanceOf(ForbiddenError);
});
