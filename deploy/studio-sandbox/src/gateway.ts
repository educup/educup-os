export interface Control {
  CONTROL_TOKEN: string;
  CONTROL_ORIGIN: string;
  PREVIEW_ORIGIN: string;
  WORKSPACE_ORIGIN: string;
}
export interface ProjectApi {
  run(input: Operation, id: string): Promise<Response>;
  forward(request: Request, generation: string, revision: string): Promise<Response>;
}
export interface Operation {
  kind: "open" | "command" | "suspend" | "build";
  key: string;
  warmGeneration?: string;
  revision: string;
  seconds: number;
  argv?: string[];
  directory?: string;
  files?: Record<string, string>;
  recipe?: string;
  commands?: Record<"install" | "build" | "dev" | "typecheck" | "lint" | "test", string[]>;
  outputDir?: string;
  entry?: string;
}
type Session = { accessToken?: string; expiresAt: string; generation: string; revision: string };
const cookie = "__Host-draft";
const noStore = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
  "x-frame-options": "DENY",
};
export const reject = (status = 403) => new Response("Preview unavailable", { status, headers: noStore });

async function authorizedHeader(request: Request, secret: string) {
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(secret)) return false;
  const enc = new TextEncoder();
  const a = enc.encode(request.headers.get("authorization") ?? "");
  const b = enc.encode("Bearer " + secret);
  if (a.length !== b.length) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
  return crypto.subtle.verify("HMAC", key, await crypto.subtle.sign("HMAC", key, b), a);
}
const launchPage = `<!doctype html><meta charset=utf-8><title>Opening preview</title><p>Checking access…</p><script>
const code=location.hash.slice(1);
history.replaceState(null,"",location.pathname);
fetch("/_workspace/session",{method:"POST",headers:{"content-type":"text/plain"},body:code,redirect:"error"}).then(r=>{
 if(!r.ok)throw Error();
 location.replace("/");
}).catch(()=>document.querySelector("p").textContent="Preview expired. Open a new link from the draft.");
</script>`;
export function forwardRequest(request: Request) {
  const u = new URL(request.url);
  const headers = new Headers();
  for (const name of [
    "accept",
    "accept-language",
    "user-agent",
    "if-none-match",
    "range",
    "if-modified-since",
    "sec-websocket-protocol",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "upgrade",
  ]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (headers.get("upgrade")?.toLowerCase() === "websocket") {
    headers.set("connection", "Upgrade");
    headers.set("origin", "http://localhost:5173");
  }
  return new Request("http://localhost:5173" + u.pathname + u.search, {
    method: request.method,
    headers,
    redirect: "manual",
  });
}
function relay(
  socket: WebSocket,
  session: Session,
  revalidate: () => Promise<Session | null>,
  protocol: string | null,
) {
  const [client, server] = Object.values(new WebSocketPair());
  let stopped = false;
  function close() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const end of [server, socket])
      try {
        end.close(1000, "Preview ended");
      } catch {}
  }
  const timer = setInterval(async () => {
    const current = await revalidate().catch(() => null);
    if (!current || current.generation !== session.generation || Date.parse(session.expiresAt) <= Date.now()) close();
  }, 4000);
  for (const [from, to] of [
    [server, socket],
    [socket, server],
  ]) {
    from.accept();
    from.addEventListener("close", close);
    from.addEventListener("error", close);
    from.addEventListener("message", (e) => {
      try {
        if (!stopped) to.send(e.data);
      } catch {
        close();
      }
    });
  }
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: protocol ? { "sec-websocket-protocol": protocol } : {},
  });
}
export async function gateway(
  req: Request,
  env: Control,
  project: (id: string) => ProjectApi,
  network: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(req.url);
  if (url.protocol !== "https:" || url.port || !env.CONTROL_ORIGIN || !env.WORKSPACE_ORIGIN || !env.PREVIEW_ORIGIN)
    return reject();
  if (url.origin === env.CONTROL_ORIGIN) {
    const id = url.pathname.match(/^\/v1\/([db]-[a-f0-9]{48})$/)?.[1];
    if (!id || req.method !== "POST" || !(await authorizedHeader(req, env.CONTROL_TOKEN))) return reject();
    const p = await req.json<Operation>();
    if (
      !p ||
      !["open", "command", "suspend", "build"].includes(p.kind) ||
      id.startsWith("d-") !== ["open", "suspend"].includes(p.kind) ||
      !Number.isInteger(p.seconds) ||
      p.seconds < 1 ||
      p.seconds > 300 ||
      !/^[a-f0-9]{64}$/.test(p.revision) ||
      !/^[-0-9a-f]{36}$/.test(p.key)
    )
      return reject(400);
    return project(id).run(p, id);
  }
  const id = url.hostname.split(".")[0];
  if (
    !/^d-[a-f0-9]{48}$/.test(id) ||
    url.origin !== "https://" + id + "." + new URL(env.PREVIEW_ORIGIN).hostname ||
    env.WORKSPACE_ORIGIN === url.origin
  )
    return reject();
  const origin = req.headers.get("origin");
  const ws = req.headers.get("upgrade")?.toLowerCase() === "websocket";
  if ((origin && origin !== url.origin) || (ws && !origin)) return reject();
  if (url.pathname === "/_workspace/open" && req.method === "GET")
    return new Response(launchPage, {
      headers: {
        ...noStore,
        "content-type": "text/html;charset=utf-8",
        "content-security-policy":
          "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    });
  async function authorize(token: string) {
    const answer = await network(env.WORKSPACE_ORIGIN + "/api/apps/preview", {
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer " + token, origin: url.origin },
      signal: AbortSignal.timeout(5000),
    });
    if (!answer.ok) return null;
    const session = await answer.json<Session>();
    return session?.generation && session.revision && Date.parse(session.expiresAt) > Date.now() ? session : null;
  }
  if (url.pathname === "/_workspace/session" && req.method === "POST" && origin === url.origin) {
    const code = await req.text();
    if (!/^slp_[A-Za-z0-9_-]{32,82}$/.test(code)) return reject();
    const session = await authorize(code);
    if (!session?.accessToken || !/^slv_[A-Za-z0-9_-]{32,82}$/.test(session.accessToken)) return reject();
    const seconds = Math.min(900, Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000));
    return new Response(null, {
      status: 204,
      headers: {
        ...noStore,
        "set-cookie":
          cookie + "=" + session.accessToken + "; Max-Age=" + seconds + "; Path=/; Secure; HttpOnly; SameSite=Strict",
      },
    });
  }
  if (
    !["GET", "HEAD"].includes(req.method) ||
    url.pathname.startsWith("/_workspace/") ||
    (req.headers.has("upgrade") && !ws)
  )
    return reject();
  const token = req.headers.get("cookie")?.match(/(?:^|;\s*)__Host-draft=(slv_[A-Za-z0-9_-]{32,82})(?:;|$)/)?.[1];
  if (!token) return reject();
  const access = await authorize(token);
  if (!access || access.accessToken) return reject();
  const result = await project(id).forward(forwardRequest(req), access.generation, access.revision);
  if (ws)
    return result.status === 101 && result.webSocket
      ? relay(result.webSocket, access, () => authorize(token), result.headers.get("sec-websocket-protocol"))
      : reject();
  if (result.status >= 300 && result.status < 400 && result.status !== 304) return reject(502);
  const headers = new Headers(noStore);
  headers.set(
    "content-security-policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' wss://" +
      url.host +
      "; worker-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  );
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  for (const h of ["content-type", "etag", "content-range", "accept-ranges", "last-modified"]) {
    const value = result.headers.get(h);
    if (value) headers.set(h, value);
  }
  return new Response(result.body, { status: result.status, headers });
}
