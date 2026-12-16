import { type InstallationContextV1, sameInstallation } from "../installation-context";
import type { McpSession } from "./mcp";

export const panelMime = "text/html;profile=mcp-app";
export interface PanelInstallation extends InstallationContextV1 {
  resourceUri: string;
  entry: string;
  tools: readonly string[];
  /** Server-approved scalar fields. Raw text can repeat fields omitted from structured content. */
  fields: readonly string[];
  allowText?: boolean;
}

export function toolAudience(meta: Record<string, unknown> | undefined) {
  const ui = meta?.ui;
  if (ui === undefined) return { model: true, app: true };
  if (!ui || typeof ui !== "object" || Array.isArray(ui)) return null;
  const { visibility, resourceUri } = ui as Record<string, unknown>;
  if (resourceUri !== undefined && (typeof resourceUri !== "string" || !/^ui:\/\/[^\s]+$/.test(resourceUri)))
    return null;
  if (visibility === undefined) return { model: true, app: true, resourceUri };
  if (!Array.isArray(visibility) || !visibility.length || visibility.some((v) => v !== "model" && v !== "app"))
    return null;
  return { model: visibility.includes("model"), app: visibility.includes("app"), resourceUri };
}

// The caller supplies a dedicated connection and a live permission check bound to the operator and case.
export async function openPanel(
  session: McpSession,
  installation: PanelInstallation,
  input: Record<string, unknown>,
  authorized: (binding: PanelInstallation, tool: string) => Promise<InstallationContextV1 | null>,
  signal?: AbortSignal,
) {
  const { resourceUri, entry, tools } = installation;
  async function check() {
    signal?.throwIfAborted();
    const current = await authorized(installation, entry);
    if (!current || !sameInstallation(installation, current)) throw new Error("Panel unavailable");
    signal?.throwIfAborted();
  }
  await check();
  if (!session.panel) throw new Error("Unsupported session");
  const catalog = await session.panel.list();
  const allowed = catalog.filter((t) => tools.includes(t.name) && (t.ui === undefined || t.ui?.app));
  const matches = allowed.filter((t) => t.name === entry);
  const tool = matches[0];
  if (matches.length !== 1 || !tool?.readOnlyHint || tool.destructiveHint || tool.ui?.resourceUri !== resourceUri)
    throw new Error("Invalid panel entry");
  await check();
  const html = await session.panel.read(resourceUri);
  await check();
  const result = await session.callTool(entry, input);
  await check();
  if (result.isError) throw new Error("Panel request failed");
  const data: Record<string, unknown> = {};
  if (result.data && typeof result.data === "object" && !Array.isArray(result.data)) {
    for (const [key, value] of Object.entries(result.data)) {
      if (
        installation.fields.includes(key) &&
        key !== "__proto__" &&
        (value === null || ["boolean", "string", "number"].includes(typeof value))
      )
        data[key] = value;
    }
  }
  return {
    html,
    result: { content: installation.allowText ? result.content : "", data },
    tools: allowed.map((t) => t.name),
  };
}

// One owner per visible panel. A new navigation invalidates even a late response from an earlier visit to the same case.
export class PanelSlot {
  private active?: AbortController;
  clear() {
    this.active?.abort();
    this.active = undefined;
  }
  async load(
    binding: PanelInstallation,
    input: Record<string, unknown>,
    connect: (binding: PanelInstallation, signal: AbortSignal) => Promise<McpSession>,
    resolve: Parameters<typeof openPanel>[3],
  ) {
    this.clear();
    const controller = new AbortController();
    this.active = controller;
    const { signal } = controller;
    const current = await resolve(binding, binding.entry);
    signal.throwIfAborted();
    if (!current || !sameInstallation(binding, current)) throw new Error("Panel unavailable");
    const session = await connect(binding, signal);
    let response: Awaited<ReturnType<typeof openPanel>>;
    try {
      response = await openPanel(session, binding, input, resolve, signal);
    } finally {
      await session.close();
    }
    signal.throwIfAborted();
    const latest = await resolve(binding, binding.entry);
    signal.throwIfAborted();
    if (!latest || !sameInstallation(binding, latest)) throw new Error("Panel unavailable");
    return response;
  }
}
