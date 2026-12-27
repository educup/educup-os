import type { Bundle, Client, Review, Session, Values } from "./studio-data";

const policy =
  "default-src 'none'; base-uri 'none'; connect-src 'none'; form-action 'none'; frame-src 'none'; script-src 'unsafe-inline' data:; img-src data:; font-src data:; style-src 'unsafe-inline' data:; object-src 'none'; worker-src 'none'";
function encoded(mime: string, source: string) {
  return "data:" + mime + ";charset=utf-8," + encodeURIComponent(source).replaceAll("'", "%27");
}
const escapeAttribute = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** Only inside an opaque-origin, scripts-only sandbox. Host credentials and member metadata
 * are never passed as data or concatenated into the artifact. */
export function frameHtml(bundle: Bundle) {
  const { entry, files } = bundle;
  const html = Object.hasOwn(files, entry) ? files[entry] : undefined;
  if (!html || !entry.endsWith(".html")) throw Error("entry");
  const root = "https://app.invalid/";
  const lookup = (reference: string) => {
    try {
      const url = new URL(reference, root + entry);
      if (url.origin !== "https://app.invalid") return;
      const path = decodeURIComponent(url.pathname.slice(1));
      if (!Object.hasOwn(files, path)) return;
      const value = files[path];
      const mime = path.endsWith(".css")
        ? "text/css"
        : /\.m?js$/.test(path)
          ? "text/javascript"
          : path.endsWith(".svg")
            ? "image/svg+xml"
            : undefined;
      if (mime && value !== undefined) return encoded(mime, value);
    } catch {}
  };
  let size = 0;
  const markup = html.replace(
    /<(script|img|link|source)\b([^<>]{0,4096})>/gi,
    (raw: string, tag: string, attrs: string) => {
      const attributes = attrs.replace(
        /(\s(?:src|href)\s*=\s*)(["'])([^"'<>]{1,512})\2/gi,
        (match: string, p: string, quote: string, ref: string) => {
          const asset = lookup(ref);
          if (!asset) return match;
          size += asset.length;
          if (size > 16000000) throw Error("bundle limit");
          return p + quote + asset + quote;
        },
      );
      return raw.slice(0, tag.length + 1) + attributes + ">";
    },
  );
  return (
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><meta name="referrer" content="no-referrer">' +
    markup.replace(/^\s*<!doctype\s+html>/i, "")
  );
}
export const objectValue = (raw: unknown): raw is Values => !!raw && typeof raw === "object" && !Array.isArray(raw);
export type Ask = { request: Values; review: Review; decide: (ids: string[] | null) => void };
export type FrameHooks = {
  approve: (receiptId: string) => void;
  ask: (request: Values, review: Review) => Promise<string[] | null>;
  notice: () => void;
  screen: (full: boolean) => void;
};
export function hostBridge(
  c: Client,
  session: Session | undefined,
  hooks: FrameHooks,
  send: (message: Values) => void,
) {
  let alive = true,
    inflight = 0,
    quota = 90,
    start = Date.now(),
    selecting = false;
  const active = () => alive && (!session || Date.parse(session.expiresAt) > Date.now());
  const receive = async (raw: unknown) => {
    if (!active() || !objectValue(raw)) return;
    if (Date.now() - start >= 60000) {
      quota = 90;
      start = Date.now();
    }
    if (--quota < 0 || inflight >= 6) return;
    const { type, id, action, body } = raw;
    const permits = (p: string) => session?.identity.permissions.includes(p) ?? false;
    if (type === "notify" && permits("notifications")) {
      hooks.notice();
      return;
    }
    if (type === "approvals" && permits("data") && typeof raw.receiptId === "string" && raw.receiptId.length <= 64) {
      hooks.approve(raw.receiptId);
      return;
    }
    if (type === "directory" && permits("directory") && typeof raw.kind === "string") {
      send({
        type: "directory",
        kind: raw.kind,
        items:
          raw.kind === "team" || raw.kind === "teams" || raw.kind === "role" ? (session?.identity.teams ?? []) : [],
      });
      return;
    }
    if (type === "fullscreen" && permits("navigation")) {
      hooks.screen(raw.value === true);
      return;
    }
    if (
      type !== "runtime" ||
      typeof id !== "string" ||
      id.length > 80 ||
      typeof action !== "string" ||
      !objectValue(body)
    )
      return;
    const answer = (reply: Values) => {
      if (active()) send({ type: "runtime-result", id, ...reply });
    };
    inflight++;
    try {
      if (JSON.stringify(body).length > 360000 || !session) throw Error();
      if (action === "context") {
        answer({ result: session.identity });
        return;
      }
      if (action === "workspace" && !selecting) {
        selecting = true;
        try {
          const input = { ...session.handle, request: body };
          const review = await c.call<Review>("workspace", input);
          if (!active()) return;
          const selection = await hooks.ask(body, review);
          if (!active() || !selection) throw Error();
          const result = await c.call("workspace", { ...input, selection, approval: review.approval });
          answer({ result });
          return;
        } finally {
          selecting = false;
        }
      }
      if (action !== "call" && action !== "resource") throw Error();
      const result = await c.call(action, { ...session.handle, input: body });
      answer({ result });
    } catch {
      answer({ error: "unavailable" });
    } finally {
      inflight--;
    }
  };
  return {
    receive,
    close: () => {
      alive = false;
    },
  };
}
/** The native WebView hosts this trusted bridge. All application markup stays in its child
 * sandbox. Use both Android's document event and iOS's window event for the host reply. */
export function phoneShell(bundle: Bundle, theme: string, locale: string) {
  const html = frameHtml(bundle);
  const settings = JSON.stringify({
    theme: theme === "dark" ? "dark" : "light",
    locale: locale.slice(0, 32),
  }).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${policy.replace("frame-src 'none'", "frame-src 'self' about:")}"><style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style></head><body><script>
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
