import type { App, Scope } from "./access";

/** Only the trusted bridge runs on the Worker. Uploaded files remain inert assets.
 * The launch handle is held in an HttpOnly host cookie. Application JS never sees the bearer. */
export interface EdgeManifest extends Scope {
  origin: string;
  identity: string;
  digest: string;
  entry: string;
  audience: App["audience"];
  publicRoutes: string[];
  paths: string[];
}
export const edgeProgram = (settings: EdgeManifest) => "const config=" + JSON.stringify(settings) + ";\n" + worker;
const worker = String.raw`
const platform=config.origin;
const base=platform+"/api/apps/run/"+config.orgId+"/"+config.appId+"/";
const incoming="/_workspace/";
const marker="/_workspace_asset.txt";
const cookie="__Host-workspace_session";
const hardening={
 "cache-control":"private, no-store",
 "content-security-policy":"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'none'",
 "x-content-type-options":"nosniff","referrer-policy":"no-referrer",
 "permissions-policy":"camera=(), microphone=(), geolocation=(), payment=()",
 "cross-origin-resource-policy":"same-origin","cross-origin-opener-policy":"same-origin"
};
const fail=(n)=>new Response(null,{status:n,headers:hardening});
const markerPage=()=>new Response(config.digest,{headers:{...hardening,"content-type":"text/plain"}});
const begin=()=>new Response('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Opening app</title><script defer src="/_workspace/start.js"></script></head><body><p>Opening app…</p></body></html>',{headers:{...hardening,"content-type":"text/html;charset=UTF-8"}});
const js=()=>new Response(
 'const code=location.hash.slice(1); history.replaceState(null,"",location.pathname);'+
 'fetch("/_workspace/exchange",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code})})'+
 '.then(r=>{if(r.ok){location.replace("/");return;}throw Error()}).catch(()=>{document.querySelector("p").textContent="Return to your workspace to reopen this app."})',
 {headers:{...hardening,"content-type":"text/javascript;charset=UTF-8"}});
const remote=(action,origin,body,session)=>fetch(base+action,{method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),headers:{
 "content-type":"application/json",origin,...(session?{authorization:"Bearer "+session}:{})
},body:JSON.stringify(body)});
const validCookie=(req)=>{
 const all=(req.headers.get("cookie")||"").split(";").map(p=>p.trim()).filter(p=>p.startsWith(cookie+"="));
 const token=all[0]?.slice(cookie.length+1);
 return all.length===1&&/^sls_[a-zA-Z0-9_-]{32,96}$/.test(token)?token:null;
};
const scopedCookie=(value,age)=>cookie+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+age;
async function bridge(req,origin,action,session){
 if(req.method!=="POST"||req.headers.get("origin")!==origin||req.headers.get("content-type")?.split(";")[0]!=="application/json")return fail(403);
 if(!["exchange","context","call","resource","close"].includes(action))return fail(404);
 if(action!=="exchange"&&!session)return fail(401);
 if(Number(req.headers.get("content-length"))>131072)return fail(413);
 let body;
 try{const raw=await req.text(); if(raw.length>(action==="resource"?360000:131072))return fail(413);body=JSON.parse(raw)}catch{return fail(400)}
 const answer=await remote(action,origin,body,action==="exchange"?null:session);
 if(!answer.ok)return fail(answer.status);
 if(action==="exchange"){
   const handle=(await answer.json()).result;
   if(!/^sls_[a-zA-Z0-9_-]{32,96}$/.test(handle?.token||""))return fail(403);
   return new Response(null,{status:204,headers:{...hardening,"set-cookie":scopedCookie(handle.token,600)}});
 }
 return new Response(answer.body,{status:answer.status,headers:{...hardening,"content-type":"application/json",...(action==="close"?{"set-cookie":scopedCookie("",0)}:{})}});
}
async function serve(req,env){
 const url=new URL(req.url);
 const origin=url.origin;
 const path=url.pathname;
 if(url.protocol!=="https:")return fail(400);
 const session=validCookie(req);
 const read=req.method==="GET"||req.method==="HEAD";
 if(read&&path==="/_workspace/version")return markerPage();
 if(read&&path==="/_workspace/asset"){
   const result=await env.ASSETS.fetch(new Request(origin+marker));
   return result.ok?new Response(result.body,{headers:{...hardening,"content-type":"text/plain"}}):fail(503);
 }
 if(read&&path==="/_workspace/open")return begin();
 if(read&&path==="/_workspace/start.js")return js();
 if(path.startsWith(incoming))return bridge(req,origin,path.slice(incoming.length),session);
 if(!read)return fail(405);
 let key;
 try{key=path==="/"?config.entry:decodeURIComponent(path.slice(1))}catch{return fail(400)}
 if(!config.paths.includes(key)||key.startsWith("_workspace/"))return fail(404);
 const isPublic=["hybrid","public"].includes(config.audience)&&config.publicRoutes.includes(key);
 if(!isPublic&&!session){
   if(req.method==="GET"&&req.headers.get("sec-fetch-dest")==="document"){
     const next=new URL("/org/"+config.orgId+"/apps",platform);
     next.searchParams.set("app",config.appId);
     next.searchParams.set("standalone",origin);
     return new Response(null,{status:302,headers:{...hardening,location:next.href}});
   }
   return fail(401);
 }
 // The authorizer checks the live release and the exact requesting domain even for public assets.
 const allowed=await remote("serving",origin,{digest:config.digest,key},isPublic?null:session);
 if(!allowed.ok)return fail(allowed.status);
 const target=new URL(origin+"/"+key.split("/").map(encodeURIComponent).join("/"));
 const asset=await env.ASSETS.fetch(new Request(target.href,{method:req.method}));
 if(!asset.ok)return fail(404);
 const headers=new Headers(hardening);
 headers.set("content-type",asset.headers.get("content-type")||"application/octet-stream");
 return new Response(asset.body,{status:asset.status,headers});
}
export default {async fetch(req,env){try{return await serve(req,env)}catch{return fail(503)}}};
`;
