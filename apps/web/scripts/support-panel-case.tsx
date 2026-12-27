/** Browser entry for the isolated synthetic panel check. No production account or app state. */
import { createRoot } from "react-dom/client";
import { SupportPanel } from "../src/components/SupportPanel";

const root = createRoot(document.body.appendChild(document.createElement("main")));
const sample = JSON.parse(document.querySelector("#fixture")?.textContent ?? '""') as string;
// Only the test fixture reports its rendered text. The host never reads the frame's DOM.
const observe = `<script>
const publish=()=>parent.postMessage({check:true,heading:document.querySelector("strong").textContent,
 value:document.querySelector("output").textContent,theme:document.documentElement.style.colorScheme},"*");
new MutationObserver(publish).observe(document.documentElement,{subtree:true,attributes:true,childList:true,characterData:true});
window.addEventListener("message",event=>{if(event.source===parent&&event.data==="refresh")document.querySelector("button").click()});
</script>`;
const state = { heading: "", value: "", theme: "", calls: 0, origin: "" };
window.addEventListener("message", (e) => {
  if (e.source !== document.querySelector("iframe")?.contentWindow || e.data?.check !== true) return;
  state.heading = e.data.heading;
  state.value = e.data.value;
  state.theme = e.data.theme;
  state.origin = e.origin;
});
const read = async (name: string, signal: AbortSignal) => {
  signal.throwIfAborted();
  if (name !== "receipt_detail") throw Error("Unexpected tool");
  state.calls++;
  if (state.calls > 1) throw Error("Unavailable");
  return { content: "", data: { receipt: "R-42 · 2 items" } };
};
const initial = { input: { external_id: "sample-42" }, text: "Receipt summary", data: { receipt: "R-42" } };
const render = (dark: boolean, fallback = false) => {
  root.render(
    <SupportPanel
      title="Receipt summary"
      sessionId={fallback ? "no-app" : "receipts"}
      html={fallback ? "<main>Not an app</main>" : sample + observe}
      initial={initial}
      read={read}
      display={dark ? { theme: "dark", locale: "es-MX" } : { theme: "light", locale: "en-US" }}
    />,
  );
};
const wait = async (condition: () => boolean, step: string) => {
  for (let n = 0; n < 140; n++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw Error(`${step} ${JSON.stringify(state)}${document.querySelector("main")?.textContent}`);
};
async function check() {
  render(false);
  const frame = () => document.querySelector("iframe");
  await wait(
    () =>
      state.value === "R-42" &&
      state.heading === "Receipt" &&
      state.theme === "light" &&
      state.origin === "null" &&
      Number(frame()?.height) !== 320,
    "display",
  );
  const target = frame()?.contentWindow;
  if (!target || frame()?.getAttribute("sandbox") !== "allow-scripts" || !Number(frame()?.height))
    throw Error("Missing opaque frame");
  render(true);
  await wait(() => state.heading === "Recibo" && state.theme === "dark", "localization");
  target.postMessage("refresh", "*");
  await wait(() => state.calls === 1 && state.value === "R-42 · 2 items", "read");
  target.postMessage("refresh", "*");
  await wait(() => state.calls === 2 && state.value === "No disponible", "error");
  render(false, true);
  await wait(() => !frame() && document.querySelector("main")?.textContent === "Receipt summary", "fallback");
  root.unmount();
  return "ok";
}
document.documentElement.dataset.status = "running";
void check().then(
  (result) => {
    document.documentElement.dataset.status = result;
  },
  (e) => {
    document.documentElement.dataset.status = String(e);
  },
);
