/** Exercise the real template and React host. No app or workspace session is used. */

import type { Bundle, Client, Session } from "@agenteschat/client/lib/studio-data";
import { hostBridge } from "@agenteschat/client/lib/studio-frame";
import { createRoot } from "react-dom/client";
import { phoneShell } from "../../mobile/src/features/studio/phone-shell";
import { Isolated, type Port } from "../src/components/studio/Isolated";

const bundle = JSON.parse(document.querySelector("#fixture")?.textContent ?? "null") as Bundle;
const out = (s: string) => {
  document.documentElement.dataset.status = s;
};
out("running");
const handle: { current: Port | null } = { current: null };
const root = createRoot(document.body.appendChild(document.createElement("main")));
const identity = {
  appId: "fixture",
  releaseId: "version",
  version: "hash",
  name: "Time off",
  environment: "production",
  permissions: ["data", "notifications", "directory"],
  identity: null,
  teams: [{ id: "group", label: "Team A" }],
  operations: [
    { id: "list_requests", description: "", approval: "none" },
    { id: "request_leave", description: "", approval: "required" },
  ],
};
let reads = 0,
  writes = 0,
  approved = 0,
  selections = 0;
const client = {
  call: async (
    action: string,
    body: {
      token: string;
      input?: { operation?: string; args?: Record<string, unknown>; requestKey?: string };
      selection?: string[];
      approval?: string;
    },
  ) => {
    if (body.token !== "host-only") throw Error("missing host token");
    if (action === "call" && body.input?.operation === "list_requests") {
      reads++;
      return { result: { items: [] } };
    }
    if (action === "workspace" && !body.approval)
      return {
        approval: "host-approval",
        items: [
          { selection: "a", title: "Selected" },
          { selection: "b", title: "Only for review" },
        ],
      };
    if (action === "workspace" && body.selection?.join("") === "a" && body.approval === "host-approval") {
      selections++;
      return { items: ["Selected"] };
    }
    if (action === "call" && body.input?.operation === "request_leave") {
      const args = body.input.args;
      writes++;
      if (args?.title !== "Annual test" || args.teamId !== "group" || args.days !== 2 || !body.input.requestKey)
        throw Error("unexpected form payload");
      return { receiptId: "one", status: "approval" };
    }
    throw Error("unrecognized fixture call");
  },
} as unknown as Client;
const session: Session = {
  handle: { appId: "fixture", token: "host-only" },
  bundle,
  identity,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
  close: async () => {},
};
const bridge = hostBridge(
  client,
  session,
  {
    approve: (id) => {
      if (id === "one") approved++;
    },
    ask: async (_request, review) => [review.items[0]?.selection ?? ""],
    notice: () => {},
    screen: () => {},
  },
  (m) => handle.current?.send(m),
);
// Only this fixture sends assertions about the child document to the test. The production
// host never reads the embedded DOM.
bundle.files["app.js"] += `
(async()=>{
 const fail=msg=>parent.postMessage({proof:msg},"*");
 try{
 let parentDenied=false,networkDenied=false;
 try{void parent.document.body}catch{parentDenied=true}
 try{await fetch("data:text/plain,network")}catch{networkDenied=true}
 if(!parentDenied||!networkDenied||window.origin!=="null")return fail("isolation");
 let n=0;
 while((!field("team").options.length||document.documentElement.lang!=="es")&&++n<120)await new Promise(r=>setTimeout(r,20));
 if(document.documentElement.dataset.theme!=="dark"||document.documentElement.lang!=="es"||field("team").options[0]?.text!=="Team A")return fail("context");
 if(field("approved").textContent!=="0 días aprobados"||field("history").textContent!=="Aún no tienes solicitudes."||field("leave").elements.title.placeholder!=="Vacaciones")return fail("labels");
 const info=await api("context");
 if(JSON.stringify(info).includes("host-only")||info.bundle)return fail("credential");
 const share=await api("workspace",{action:"wiki.search",query:"fixture"});
 if(JSON.stringify(share)!==JSON.stringify({items:["Selected"]}))return fail("selection");
 const form=field("leave");
 const submit=form.querySelector("button");
 let submits=0;
 form.addEventListener("submit",event=>{if(event.submitter===submit)submits++});
 submit.click();
 if(submits)return fail("invalid form submitted");
 form.elements.title.value="Annual test";
 form.elements.start.value="2026-12-28";
 form.elements.end.value="2026-12-29";
 submit.click();
 if(submits!==1)return fail("local submit did not reach the handler");
 setTimeout(()=>fail("complete"),250);
 }catch(e){fail(String(e))}
})();`;
const platform = location.search.slice(1);
if (platform) {
  // Exercise both native message directions with the real WebView document and no native credentials.
  document.open();
  Object.defineProperty(window, "ReactNativeWebView", {
    value: { postMessage: (data: string) => void bridge.receive(JSON.parse(data)) },
  });
  handle.current = {
    send: (message) => {
      const parent = platform === "android" ? document : window;
      parent.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
    },
  };
  document.write(phoneShell(bundle, "dark", "es"));
  document.close();
  out("running");
}
window.addEventListener("message", (event) => {
  if (event.source !== document.querySelector("iframe")?.contentWindow || event.origin !== "null" || !event.data?.proof)
    return;
  if (event.data.proof !== "complete") out(event.data.proof);
  else out(reads >= 1 && selections === 1 && writes === 1 && approved === 1 ? "ok" : "missing host action");
});
if (!platform)
  root.render(
    <Isolated
      bundle={bundle}
      title="Time off"
      handle={handle}
      receive={bridge.receive}
      locale="es"
      theme="dark"
      failed={() => out("blocked")}
    />,
  );
