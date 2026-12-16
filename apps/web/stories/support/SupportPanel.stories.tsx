import type { Meta, StoryObj } from "@storybook/react-vite";
import { SupportPanel } from "@/components/SupportPanel";

// Standalone MCP App with no workspace-specific metadata or dependencies.
const html = `<!doctype html><main></main><script>
const send = message => parent.postMessage({jsonrpc:"2.0",...message},"*");
addEventListener("message",event=>{
 if(event.source!==parent)return;
 const {id,result,method,params}=event.data;
 if(id===1 && result){
  const context=result.hostContext;
  document.documentElement.style.colorScheme=context.theme;
  document.documentElement.lang=context.locale;
  send({method:"ui/notifications/initialized",params:{}});
 }
 if(method==="ui/notifications/tool-result"){
  const label=document.documentElement.lang==="es"?"Contacto":"Contact";
  document.querySelector("main").textContent=label+" · "+params.structuredContent.name;
  send({method:"ui/notifications/size-changed",params:{height:96}});
 }
});
send({id:1,method:"ui/initialize",params:{appInfo:{name:"contact",version:"1"},appCapabilities:{},protocolVersion:"2026-01-26"}});
</script>`;

const meta = {
  title: "Web/Support/SupportPanel",
  component: SupportPanel,
  parameters: { covers: { files: ["components/SupportPanel.tsx"] } },
  args: {
    sessionId: "example",
    html,
    title: "Contact",
    display: { theme: "light", locale: "en" },
    initial: { input: {}, text: "Example contact", data: { name: "Example" } },
  },
} satisfies Meta<typeof SupportPanel>;
export default meta;
export const Light: StoryObj<typeof meta> = {};
export const Dark: StoryObj<typeof meta> = { args: { display: { theme: "dark", locale: "es" } } };
