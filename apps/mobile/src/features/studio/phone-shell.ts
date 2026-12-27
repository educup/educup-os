import type { Bundle } from "@agenteschat/client/lib/studio-data";
import { frameHtml, framePolicy } from "@agenteschat/client/lib/studio-frame";

const escapeAttribute = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The native WebView hosts this trusted bridge. All application markup stays in its child
 * sandbox. Use both Android's document event and iOS's window event for the host reply. */
export function phoneShell(bundle: Bundle, theme: string, locale: string) {
  const html = frameHtml(bundle);
  const settings = JSON.stringify({
    theme: theme === "dark" ? "dark" : "light",
    locale: locale.slice(0, 32),
  }).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${framePolicy.replace("frame-src 'none'", "frame-src 'self' about:")}"><style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style></head><body><script>
 const config=${settings};let channel;
 const receive=(event)=>{if(!channel||event.source||typeof event.data!=="string")return;
 try{channel.postMessage(JSON.parse(event.data))}catch{}};
 document.addEventListener("message",receive);
 window.addEventListener("message",event=>{
 const frame=document.getElementById("application");
 if(frame&&event.source===frame.contentWindow&&event.origin==="null"&&!channel&&event.data?.type==="app-ready"&&event.data.version===1&&event.ports.length===1){
 channel=event.ports[0];
 channel.onmessage=e=>{try{const body=JSON.stringify(e.data);if(body&&body.length<=361000)window.ReactNativeWebView.postMessage(body)}catch{}};
 channel.postMessage({type:"theme",value:config.theme});channel.postMessage({type:"locale",value:config.locale});
 }else receive(event);
 });
 </script><iframe id="application" title="App" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeAttribute(html)}"></iframe></body></html>`;
}
