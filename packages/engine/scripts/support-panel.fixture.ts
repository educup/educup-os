/** A provider-neutral MCP Apps sample. No external accounts, network calls or persistent records.
 * Run with bun packages/engine/scripts/support-panel.fixture.ts over a local stdio transport. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
export const uri = "ui://sample/receipts/summary.html";
export const page = `<!doctype html>
<html lang="en"><head><title>Receipt</title>
<style>
  :root{font:14px system-ui;color-scheme:light dark}
  body{margin:0;padding:12px;color:CanvasText;background:Canvas}
  main{display:grid;grid-template-columns:1fr auto;align-items:center;gap:8px}
  button{font:inherit;color:inherit;background:transparent;border:1px solid GrayText;border-radius:8px;padding:8px}
  output{grid-column:1/-1}
</style>
</head><body>
<main><strong id="heading">Receipt</strong><button type="button" id="read" disabled>Refresh</button><output aria-live="polite" id="result"></output></main>
<script>
"use strict";
const byId=name=>document.getElementById(name);
const heading=byId("heading"), button=byId("read"), output=byId("result");
const words={en:["Receipt","Refresh","Unavailable"],es:["Recibo","Actualizar","No disponible"],pt:["Recibo","Atualizar","Indisponível"]};
let next=1, pending=0, initialized=false, labels=words.en;
function send(message){parent.postMessage({jsonrpc:"2.0",...message},"*");}
function display(ctx){
 const lang=String(ctx.locale||"en").split("-")[0];
 labels=Object.hasOwn(words,lang)?words[lang]:words.en;
 document.documentElement.lang=lang;
 document.documentElement.style.colorScheme=ctx.theme==="dark"?"dark":"light";
 heading.textContent=labels[0];button.textContent=labels[1];
}
function render(result){
 const data=result?.structuredContent;
 output.textContent=data&&typeof data.receipt==="string"?data.receipt:labels[2];
 button.disabled=false;
 send({method:"ui/notifications/size-changed",params:{height:Math.ceil(document.body.getBoundingClientRect().height)}});
}
addEventListener("message",event=>{
 if(event.source!==parent||event.data?.jsonrpc!=="2.0")return;
 const {id,result,params,method}=event.data;
 if(!initialized&&id===1&&result?.protocolVersion){
   initialized=true;display(result.hostContext||{});send({method:"ui/notifications/initialized",params:{}});return;
 }
 if(!initialized)return;
 if(method==="ui/notifications/host-context-changed")display(params||{});
 if(method==="ui/notifications/tool-result")render(params);
 if(pending&&pending===id){pending=0;render(result);}
 if(method==="ui/resource-teardown"){initialized=false;button.disabled=true;output.textContent="";send({id,result:{}});}
});
button.onclick=()=>{
 if(!initialized||pending)return;
 button.disabled=true;pending=++next;
 send({id:pending,method:"tools/call",params:{name:"receipt_detail",arguments:{}}});
};
send({id:1,method:"ui/initialize",params:{protocolVersion:"2026-01-26",appInfo:{name:"sample-receipts",version:"1"},appCapabilities:{}}});
</script></body></html>`;

export function receiptServer(
  display: Record<string, unknown> = { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true },
) {
  const server = new McpServer({ name: "sample-receipts", version: "1.0.0" });
  const inputSchema = { external_id: z.literal("sample-42") };
  for (const name of ["receipt_summary", "receipt_detail"]) {
    const receipt = name === "receipt_summary" ? "R-42" : "R-42 · 2 items";
    server.registerTool(
      name,
      {
        inputSchema,
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: uri, visibility: name === "receipt_summary" ? ["app", "model"] : ["app"] } },
      },
      () => ({ content: [{ type: "text", text: receipt }], structuredContent: { receipt, internal: "example only" } }),
    );
  }
  let copies = 0;
  server.registerTool(
    "copy_receipt",
    {
      inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { ui: { visibility: ["app", "model"] } },
    },
    () => {
      copies++;
      return { content: [{ type: "text", text: "Simulated" }], structuredContent: { copies } };
    },
  );
  server.registerResource("receipt", uri, { mimeType: "text/html;profile=mcp-app" }, () => ({
    contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: page, _meta: { ui: display } }],
  }));
  return server;
}
if (import.meta.main) await receiptServer().connect(new StdioServerTransport());
