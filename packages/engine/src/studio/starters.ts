import { z } from "zod";
import type { Files } from "./access";
import { leavePage, leaveScript } from "./leave";
import type { Manifest } from "./manifest";
import { type Block, install, markup } from "./registry";
import { translations } from "./starter-labels";
import { viteProject } from "./vite";

export const templates = ["dashboard", "crud", "utility", "website", "portal", "blank", "leave"] as const;
export const template = z.enum(templates);
export type Template = z.infer<typeof template>;
const escapeMarkup = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const pretty = (x: unknown) => JSON.stringify(x, null, 2) + "\n";
const baseScript = (leave = false) => `"use strict";
const one=s=>document.querySelector(s);
${translations(leave)}
const embedded=window.parent!==window;
if (embedded) {
  const channel=new MessageChannel();
  const port=channel.port1;
  port.onmessage=({data})=>{
    if(!data || typeof data!=="object")return;
    if (data.type==="theme" && ["light","dark"].includes(data.value)) document.documentElement.dataset.theme=data.value;
    if (data.type==="locale" && typeof data.value==="string")language(data.value);
    if (data.type==="notice" && typeof data.value==="string")status(data.value);
    if (data.type==="directory" && Array.isArray(data.items)) {
       for(const select of document.querySelectorAll("[data-picker]")){
         if(select.dataset.picker!==data.kind) continue;
         for(const entry of data.items.slice(0,100)) select.add(new Option(entry.label,entry.id));
       }
    }
  };
  window.parent.postMessage({type:"app-ready",version:1},"*",[channel.port2]);
  for(const control of document.querySelectorAll("[data-host]"))control.onclick=()=>port.postMessage({type:control.dataset.host});
  for(const select of document.querySelectorAll("[data-picker]"))port.postMessage({type:"directory",kind:select.dataset.picker});
} else {
  for(const el of document.querySelectorAll("[data-host],[data-picker]"))el.hidden=true;
}
one("#theme")?.addEventListener("change",e=>document.documentElement.dataset.theme=e.target.value);
one("#request")?.addEventListener("submit",e=>{
  e.preventDefault();
  status("Local example saved. Connect a backend to share requests.");
  e.target.reset();
});
`;
const crud = `const items=["Notebooks","Pens"];
const render=()=>{
 const list=one("#items");list.replaceChildren();
 items.forEach((label,i)=>{
  const row=document.createElement("li"),name=document.createElement("input"),remove=document.createElement("button");
  name.setAttribute("aria-label",translate("Edit item")+" "+(i+1));name.value=label;name.maxLength=80;
  name.onchange=()=>{ if(name.value.trim())items[i]=name.value.trim();render(); };
  remove.textContent=translate("Remove");remove.onclick=()=>{items.splice(i,1);render();};
  row.append(name," ",remove);list.append(row);
 });
};
one("#add").onsubmit=e=>{
 e.preventDefault();const title=new FormData(e.target).get("title").trim();
 if(!title)return;items.push(title);e.target.reset();render();
};
document.addEventListener("app-language",render);
render();
`;
const utility = `const input=one("#words");
input.oninput=()=>{one("#count").textContent=String(input.value.trim().split(/\\s+/).filter(Boolean).length);};
`;
const build = `import {cp,mkdir,rm} from "node:fs/promises";
await rm("dist",{recursive:true,force:true});
await mkdir("dist");
await cp("web","dist",{recursive:true});
`;
const serve = `import {resolve,sep} from "node:path";
import {realpath} from "node:fs/promises";
const root=await realpath("web");
Bun.serve({hostname:"127.0.0.1",port:3000,async fetch(request){
 try{
  const url=new URL(request.url);
  const name=await realpath(resolve(root,url.pathname==="/"? "index.html":decodeURIComponent(url.pathname.slice(1))));
  if(!name.startsWith(root+sep))return new Response(null,{status:404});
  return new Response(Bun.file(name));
 }catch{return new Response(null,{status:404})}
}});
`;
const exampleTest = `import {test,expect} from "bun:test";
test("the declared frontend and styles exist",async()=>{
 const manifest=Bun.YAML.parse(await Bun.file("app.yaml").text());
 const page=await Bun.file(manifest.output+"/"+manifest.entry).text();
 expect(page).toContain("<main");
 expect(await Bun.file("web/base.css").exists()).toBe(true);
});
`;
const controls: Record<Template, Block[]> = {
  dashboard: ["dashboard", "chart", "data-grid"],
  crud: ["crud"],
  utility: [],
  website: ["report"],
  portal: ["form", "settings"],
  blank: [],
  leave: ["date-range", "approval-card", "report"],
};
const closed = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const string = { type: "string", minLength: 1, maxLength: 100 };
const integer = { type: "integer", minimum: 1, maximum: 365 };
function leave(files: Files, manifest: Manifest) {
  const fields = closed({ days: integer, title: string, teamId: string, start: string, end: string }, [
    "days",
    "title",
  ]);
  const row = closed({ id: string, revision: integer, status: string, fields, ownerId: string });
  const specs = [
    [
      "list_requests",
      "List my leave requests",
      "list",
      "run",
      closed({}),
      closed({ items: { type: "array", items: row } }),
    ],
    ["request_leave", "Submit a leave request", "create", "records", fields, row],
    [
      "team_requests",
      "List requests from assigned teams",
      "list",
      "team",
      closed({}),
      closed({ items: { type: "array", items: row } }),
    ],
    [
      "decide_leave",
      "Review a leave request",
      "decide",
      "decide",
      closed({ id: string, revision: integer, decision: { type: "string", enum: ["approved", "rejected"] } }),
      row,
    ],
  ] as const;
  for (const [id, description, handler, permission, request, response] of specs) {
    const input = `schemas/${id}.input.json`;
    const output = `schemas/${id}.output.json`;
    files[input] = pretty(request);
    files[output] = pretty(response);
    manifest.tools.push({
      id,
      description,
      handler,
      collection: "requests",
      permission,
      input,
      output,
      approval: handler === "list" ? "none" : "required",
      enabled: true,
    });
  }
  manifest.permissions.push("data", "identity", "directory", "notifications");
  manifest.publicRoutes = [];
  files["web/app.js"] =
    baseScript(true)
      .replace("if (embedded) {", "let bridgePort;\nif (embedded) {")
      .replace("const port=channel.port1;", "const port=channel.port1; bridgePort=port;") + leaveScript;
  files["fixtures/requests.json"] = pretty([{ days: 2, title: "Example leave" }]);
  files["docs/operations.md"] =
    "Map an employee to records and a reviewer to team and decide. A reviewer must share the assigned team role and may never decide their own request. Request signatures and approvals expire when the active release changes.\\n";
}
export function starter(
  name: string,
  description: string,
  kind: Template,
  framework: "static" | "vite" = "static",
): Files {
  const blocks = controls[kind];
  const title = escapeMarkup(name);
  const page = (body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><link rel="stylesheet" href="base.css"></head>
<body><header><h1>${title}</h1><p>${escapeMarkup(description)}</p></header>
<main id="main">${body}</main>
<footer><small>Editable example · Sample data</small></footer><script src="app.js"></script></body></html>
`;
  const manifest: Manifest = {
    version: 1,
    name,
    stack: "static",
    output: "web",
    entry: "index.html",
    environment: [],
    permissions: [],
    tools: [],
    publicRoutes: ["index.html", "base.css", "app.js"],
  };
  const details =
    kind === "utility"
      ? '<label>Text<textarea id="words" rows="6"></textarea></label><output id="count" aria-live="polite">0</output>'
      : "";
  const content = kind === "leave" ? leavePage : details + blocks.map(markup).join("\n");
  const files: Files = {
    "web/index.html":
      kind === "leave"
        ? page(content).replace("Editable example · Sample data", "Updates require confirmation in the workspace")
        : page(content),
    "web/app.js": baseScript() + (kind === "crud" ? crud : kind === "utility" ? utility : ""),
    "package.json": pretty({
      name: "workspace-app",
      private: true,
      version: "1.0.0",
      type: "module",
      scripts: { dev: "bun run serve.mjs", test: "bun test", build: "bun run build.mjs" },
    }),
    "bun.lock": pretty({
      lockfileVersion: 1,
      configVersion: 1,
      workspaces: { "": { name: "workspace-app" } },
      packages: {},
    }),
    ".gitignore": "dist/\nnode_modules/\n.env\n.dev.vars\n",
    ".env.example": "# Public configuration names only. Keep values outside Git.\n",
    "build.mjs": build,
    "serve.mjs": serve,
    "test/site.test.mjs": exampleTest,
    "fixtures/example.json": pretty({ title: "Example report", completed: 28, total: 40 }),
    "README.md": `# ${name.replaceAll(/[\r\n]/g, " ")}\n\nUse Bun 1.5.0. Run ${"`"}bun run dev${"`"} and open http://127.0.0.1:3000. Run ${"`"}bun test${"`"} and ${"`"}bun run build${"`"} before publishing the contents of dist. No dependencies or workspace account are needed for the standalone page. All examples use fictional records.\n`,
    "AGENTS.md":
      "Read app.yaml and docs first. Work on a draft. Run bun test and bun run build in an isolated development environment. Keep credentials and production data out of source. Submit the exact checked revision and wait for a separate publication decision.\n",
    "docs/architecture.md":
      "The static output comes from web/. app.yaml v1 declares routes, environment variable names and reviewed operations. The workspace supplies optional host capabilities. Never ship a server credential to the browser.\n",
    "docs/access.md":
      "Access is checked on every operation. A public page creates no workspace grant. Tool declarations require separate grants for each user or role.\n",
    "docs/database.md":
      "Fixtures are fictional. Keep schema upgrades under migrations/ in ascending order. Test on an isolated copy first. Rollback switches frontend versions and preserves records.\n",
    "docs/components.md":
      "Copy selected HTML fragments into the page, then edit them. The component lock records source hashes. Compare upgrades before applying. Keep license notices with redistributed source.\n",
    "docs/integrations.md":
      "The host bridge is optional. Standalone pages must work without a parent frame. Set environment bindings per deployment and use a backend for private operations.\n",
    NOTICE:
      "Built-in example components from https://github.com/educup/educup-os, licensed AGPL-3.0-only. See https://www.gnu.org/licenses/agpl-3.0.txt. Retain source and license notices when distributing them.\n",
  };
  if (kind === "portal") {
    files["web/internal.html"] = files["web/index.html"] ?? "";
    files["web/index.html"] = page("<article><h2>Customer portal</h2><p>Public information</p></article>");
  }
  if (kind === "leave") leave(files, manifest);
  files["app.yaml"] = pretty(manifest);
  const result = install(files, ["foundations", ...blocks]).files;
  return framework === "vite" ? viteProject(result, manifest, kind, content, description, title) : result;
}
