import { z } from "zod";
import { sha256 } from "../crypto";
import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { type Files, type Scope, sha, uuid } from "./access";
import { type EdgeInput, edgeArguments, edgeReceipt, functionPlan, identifier } from "./expressions";
import { appIssuer, edgeAssertion } from "./issuer";
import { invalid, type Recheck } from "./providers";
import { fingerprint } from "./source";
import { endpoint, projectRef, type SupabaseApi } from "./supabase-api";

// Supabase injects project-wide credentials into the Edge runtime. Deploy only this fixed
// evaluator. Project data is parsed as JSON, never interpolated as code or used as a module.
const handler = String.raw`const keys=createRemoteJWKSet(new URL(issuer+"/.well-known/jwks.json"));
function calculate({op,args},input){
 const values=args.map(a=>{
  if("value" in a)return a.value;
  if(!Object.hasOwn(input,a.field))throw Error();
  return input[a.field];
 });
 const [a,b,c]=values;
 if(op==="copy")return a;
 if(op==="equal")return a===b;
 if(op==="if"&&typeof a==="boolean")return a?b:c;
 if(op==="upper"&&typeof a==="string")return a.toUpperCase();
 if(op==="lower"&&typeof a==="string")return a.toLowerCase();
 const all=values.flat();
 if(op==="count")return all.length;
 if(op==="join"&&all.every(x=>typeof x==="string")&&all.reduce((n,t)=>n+t.length,0)<=8192)return all.join("");
 if(op==="days"&&[a,b].every(date=>typeof date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&new Date(date).toISOString().slice(0,10)===date))return (Date.parse(b)-Date.parse(a))/86400000;
 if(!all.length||!all.every(Number.isFinite))throw Error();
 if(op==="sum")return all.reduce((n,x)=>n+x,0);
 if(op==="product")return all.reduce((n,x)=>n*x,1);
 if(op==="min")return Math.min(...all);
 if(op==="max")return Math.max(...all);
 if(!Number.isFinite(a)||!Number.isFinite(b))throw Error();
 if(op==="difference")return a-b;
 if(op==="ratio"&&b!==0)return a/b;
 throw Error();
}
Deno.serve(async req=>{
 try{
  if(req.method!=="POST")throw Error();
  const authorization=req.headers.get("authorization")||"";
  if(!authorization.startsWith("Bearer "))throw Error();
  const {payload:p}=await jwtVerify(authorization.slice(7),keys,{issuer,audience:issuer+"/functions/"+digest,algorithms:["ES256"],maxTokenAge:30,requiredClaims:["exp","iat","sub","jti"]});
  if(!p.sub||!p.release_id||p.capability!=="function"||p.app_id!==scope.appId||p.org_id!==scope.orgId||p.environment!=="production"||p.exp-p.iat>30||"https://"+p.project_ref+".supabase.co"!==Deno.env.get("SUPABASE_URL"))throw Error();
  const raw=await req.text();
  if(raw.length>16384)throw Error();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw))),b=>b.toString(16).padStart(2,"0")).join("");
  if(p.body!==hash)throw Error();
  const {name,args}=JSON.parse(raw);
  if(p.purpose==="probe"&&name===null)return Response.json({digest,ready:true});
  if(p.purpose!=="call"||!Object.hasOwn(actions,name))throw Error();
  const result={};
  try{
   for(const [key,expression] of Object.entries(actions[name].output)){
    const value=calculate(expression,args);
    if(typeof value==="number"&&!Number.isFinite(value))throw Error();
    result[key]=value;
   }
   if(JSON.stringify(result).length>32000)throw Error();
  }catch{return Response.json({digest,invalid:true});}
  return Response.json({digest,result});
 }catch{return new Response(null,{status:403})}
});`;
const modules = 'import {createRemoteJWKSet,jwtVerify} from "npm:jose@6.2.12";\n';
export function generateFunction(scope: Scope, issuer: string, actions: ReturnType<typeof functionPlan>) {
  const config = { scope: { appId: scope.appId, orgId: scope.orgId }, issuer, actions };
  const digest = fingerprint({ config, modules, handler });
  const slug = "workspace-" + digest.slice(0, 40);
  const source =
    modules +
    "const {scope,issuer,actions,digest}=JSON.parse(" +
    JSON.stringify(JSON.stringify({ ...config, digest })) +
    ");\n" +
    handler;
  return { source, digest, slug };
}
const deployed = z.object({
  id: uuid,
  slug: z.string(),
  status: z.string(),
  version: z.number().int().positive(),
  verify_jwt: z.boolean().optional(),
});
const response = z.object({
  digest: sha,
  ready: z.boolean().optional(),
  invalid: z.boolean().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
});
async function invoke(
  api: SupabaseApi,
  s: Scope,
  target: Omit<EdgeInput, "name" | "args">,
  name: string | null,
  args: Record<string, unknown>,
) {
  const { projectId, releaseId, subject } = target;
  const { slug, digest } = edgeReceipt.parse(target.receipt);
  const body = { name, args };
  const raw = JSON.stringify(body);
  if (Buffer.byteLength(raw) > 16384) throw new ValidationError("Reduce the function arguments");
  const token = await edgeAssertion(api.env, s, {
    project: projectRef.parse(projectId),
    releaseId,
    subject,
    digest,
    body: sha256(raw),
    probe: name === null,
  });
  const out = await api.request("/functions/v1/" + slug, response, {
    method: "POST",
    body,
    data: { ref: projectId, token },
  });
  if (out.digest !== digest) throw new ForbiddenError();
  return out;
}
export async function prepareFunctions(
  api: SupabaseApi,
  s: Scope,
  ref: string,
  files: Files,
  names: string[],
  guard: Recheck,
  restore = false,
) {
  if (!names.length) return;
  const { source, digest, slug } = generateFunction(s, appIssuer(api.env, s), functionPlan(names, files));
  const prefix = endpoint(ref) + "/functions";
  const existing = (await api.request(prefix, z.array(deployed))).find((row) => row.slug === slug);
  if (!existing && restore) throw invalid("function_unavailable");
  const body = new FormData();
  // The function checks an app-specific issuer, resource and body digest itself. The legacy
  // platform verifier expects Supabase Auth tokens and cannot validate this service assertion.
  body.append("metadata", JSON.stringify({ name: slug, entrypoint_path: "index.js", verify_jwt: false }));
  body.append("file", new Blob([source], { type: "application/javascript" }), "index.js");
  const row =
    existing ??
    (await api.request(prefix + "/deploy", deployed, {
      method: "POST",
      guard,
      query: new URLSearchParams({ slug }),
      body,
    }));
  if (row.slug !== slug || row.status !== "ACTIVE" || row.verify_jwt === true) throw invalid("function_failed");
  const receipt = edgeReceipt.parse({ id: row.id, slug, version: row.version, digest });
  await guard();
  const check = await invoke(api, s, { projectId: ref, releaseId: s.appId, subject: s.appId, receipt }, null, {});
  if (!check.ready) throw invalid("function_failed");
  return receipt;
}
export async function callFunction(api: SupabaseApi, s: Scope, target: EdgeInput) {
  try {
    const out = await invoke(api, s, target, identifier.parse(target.name), edgeArguments.parse(target.args));
    if (out.invalid) throw new ValidationError("Check the fields supplied to the function");
    if (!out.result) throw invalid("function_failed");
    return out.result;
  } catch (error) {
    if (error instanceof ValidationError || error instanceof ForbiddenError) throw error;
    throw new ConflictError("Function unavailable", "app_provider_unconfigured");
  }
}
