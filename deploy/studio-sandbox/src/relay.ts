// A workers.dev account has no wildcard route to a Worker. Each draft gets a
// fixed, inert front door. Its only binding is the gateway, never the container.
type Settings = { RELAY_ACCOUNT?: string; RELAY_TOKEN?: string; PREVIEW_ORIGIN: string };
export type RelayLease = { id: string; tag: string };
type Call = Pick<RequestInit, "method" | "body" | "headers">;
type SettingsReply = { tags?: string[] };
type Status = { enabled: boolean; previews_enabled?: boolean };

const valid = /^d-[a-f0-9]{48}$/;
const relayDomain = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;
const gateway = "workspace-preview";
export function relayLease(settings: Settings, id: string): RelayLease | undefined {
  const url = new URL(settings.PREVIEW_ORIGIN);
  if (!url.hostname.endsWith(".workers.dev") && !settings.RELAY_ACCOUNT && !settings.RELAY_TOKEN) return;
  if (
    !valid.test(id) ||
    !relayDomain.test(url.hostname) ||
    url.origin !== settings.PREVIEW_ORIGIN ||
    url.protocol !== "https:" ||
    url.port ||
    !settings.RELAY_TOKEN ||
    !settings.RELAY_ACCOUNT
  )
    throw Error("Inconsistent preview routing");
  return { id, tag: "workspace-preview-" + crypto.randomUUID() };
}

function api(env: Settings, lease: RelayLease, network: typeof fetch) {
  if (
    !/^[0-9a-f]{32}$/.test(env.RELAY_ACCOUNT ?? "") ||
    !valid.test(lease.id) ||
    !/^workspace-preview-[0-9a-f-]{36}$/.test(lease.tag) ||
    !env.RELAY_TOKEN
  )
    throw Error("Invalid relay settings");
  const path = "https://api.cloudflare.com/client/v4/accounts/" + env.RELAY_ACCOUNT + "/workers/scripts/" + lease.id;
  return async function request<T>(suffix: string, init: Call = {}, missing = false): Promise<T | null> {
    const headers = new Headers(init.headers);
    headers.set("authorization", "Bearer " + env.RELAY_TOKEN);
    const res = await network(path + suffix, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    const body = await res.json<{ success: boolean; result: T; errors?: Array<{ code: number }> }>();
    if (missing && res.status === 404 && body.errors?.some((e) => [10007, 10090].includes(e.code))) return null;
    if (!res.ok || body.success !== true) throw Error("Relay API rejected request");
    return body.result;
  };
}

function script(origin: string, tag: string) {
  const form = new FormData();
  form.append(
    "metadata",
    JSON.stringify({
      main_module: "index.mjs",
      compatibility_date: "2026-03-15",
      tags: [tag],
      bindings: [{ type: "service", name: "GATEWAY", service: gateway }],
    }),
  );
  const code = `export default {fetch(request,env){
    if (new URL(request.url).origin!==${JSON.stringify(origin)})return new Response(null,{status:403});
    return env.GATEWAY.fetch(request);
  }}`;
  form.append("index.mjs", new Blob([code], { type: "application/javascript+module" }), "index.mjs");
  return form;
}

export async function createRelay(env: Settings, lease: RelayLease, network: typeof fetch = fetch) {
  const request = api(env, lease, network);
  const domain = new URL(env.PREVIEW_ORIGIN).hostname;
  if (!relayDomain.test(domain)) throw Error("Invalid relay origin");
  const current = await request<SettingsReply>("/settings", {}, true);
  if (!current) {
    await request("", {
      method: "PUT",
      body: script("https://" + lease.id + "." + domain, lease.tag),
      headers: { "if-none-match": "*" },
    });
  }
  const owned = current ?? (await request<SettingsReply>("/settings"));
  if (!owned?.tags?.includes(lease.tag)) throw Error("Relay name in use");
  const state = await request<Status>("/subdomain");
  if (!state?.enabled || state.previews_enabled !== false) {
    const ready = await request<Status>("/subdomain", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, previews_enabled: false }),
    });
    if (!ready?.enabled || ready.previews_enabled) throw Error("Relay not enabled");
  }
}
export async function deleteRelay(env: Settings, lease: RelayLease, network: typeof fetch = fetch) {
  const request = api(env, lease, network);
  const current = await request<SettingsReply>("/settings", {}, true);
  if (current?.tags?.includes(lease.tag)) await request("", { method: "DELETE" }, true);
}
