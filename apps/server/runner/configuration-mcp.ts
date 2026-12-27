import { createHash } from "node:crypto";
import type { ConfigurationCommand, ConfigurationReply } from "@agenteschat/adapters/machine-protocol";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { RunnerError } from "./errors";

const commandName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const variable = /^[A-Z_][A-Z0-9_]{0,127}$/;
const reserved = /^(?:EDUCUP_|AGENTES_|BUN_|NODE_|DYLD_|LD_|PYTHON|GIT_|SSH_|AWS_|PATH$|HOME$|SHELL$|COMSPEC$)/i;
const invalid = () => new RunnerError("bad_request", "Check the selected MCP server and its requirements.");
const refused = () =>
  new RunnerError("not_allowed", "Review this server and its current tools on the selected computer.");
const binary = (name: string) => {
  if (typeof name !== "string" || !commandName.test(name)) throw invalid();
  return Bun.which(name);
};
const portable = (v: unknown): string => {
  if (Array.isArray(v)) return "[" + v.map(portable).join(",") + "]";
  if (v && typeof v === "object")
    return (
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + portable((v as Record<string, unknown>)[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(v);
};
/** Ephemeral on purpose. A personal turn never inherits the computer's other MCPs, accounts or
 * configuration files. Each call initializes afresh and verifies the approved tool before invoking it. */
export async function runConfigurationCommand(
  request: ConfigurationCommand,
  cwd: string,
  abort?: AbortSignal,
): Promise<ConfigurationReply> {
  if (abort?.aborted) throw refused();
  if (request.action === "check") {
    if (!Array.isArray(request.commands) || request.commands.length > 128) throw invalid();
    return { commands: request.commands.filter((k) => binary(k) !== null) };
  }
  if (request.action !== "list" && request.action !== "call") throw invalid();
  const { command, args = [], environment = {}, platforms } = request.server;
  const platform = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
  if (!Array.isArray(platforms) || !platforms.includes(platform)) throw refused();
  const executable = binary(command);
  if (!executable) throw new RunnerError("not_found", "Install the requested program on this computer.");
  if (
    !Array.isArray(args) ||
    args.length > 64 ||
    args.some(
      (a) =>
        typeof a !== "string" ||
        !/^-*[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,126}$/.test(a) ||
        /token|password|secret|api.key/i.test(a),
    )
  )
    throw invalid();
  const env: Record<string, string> = Object.create(null);
  if (Object.keys(environment).length > 64) throw invalid();
  for (const [key, ref] of Object.entries(environment)) {
    if (
      !variable.test(key) ||
      ref.source !== "local-environment" ||
      !variable.test(ref.name) ||
      reserved.test(key) ||
      reserved.test(ref.name)
    )
      throw invalid();
    const value = process.env[ref.name];
    if (!value) throw new RunnerError("not_found", "A local environment reference is missing.");
    env[key] = value;
  }
  const mask = (text: string) =>
    Object.values(env).reduce((value, secret) => value.replaceAll(secret, "[redacted]"), text);
  const transport = new StdioClientTransport({ command: executable, args, env, cwd, stderr: "ignore" });
  const client = new Client({ name: "educup-os", version: "1.0" });
  const signal = AbortSignal.any([AbortSignal.timeout(25_000), ...(abort ? [abort] : [])]);
  let changed = false;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    changed = true;
  });
  const cancel = () => {
    void client.close().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await client.connect(transport, { signal });
    let cursor: string | undefined;
    const seen = new Set<string>();
    const tools: NonNullable<ConfigurationReply["tools"]> = [];
    let size = 0;
    do {
      const result = await client.listTools(cursor ? { cursor } : undefined, { signal });
      for (const t of result.tools) {
        if (!commandName.test(t.name) || tools.some((old) => old.name === t.name) || tools.length >= 128)
          throw refused();
        const info = {
          name: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema,
          annotations: t.annotations ?? null,
        };
        const encoded = portable(info);
        size += Buffer.byteLength(encoded);
        if (size > 512000 || mask(encoded) !== encoded) throw refused();
        tools.push({ ...info, digest: "sha256:" + createHash("sha256").update(encoded).digest("hex") });
      }
      cursor = result.nextCursor;
      if (cursor && (seen.has(cursor) || seen.size >= 32)) throw refused();
      if (cursor) seen.add(cursor);
    } while (cursor);
    if (changed || signal.aborted) throw refused();
    if (request.action === "list") return { tools };
    const approved = tools.find((t) => t.name === request.tool);
    if (!approved || approved.digest !== request.digest) throw refused();
    const response = await client.callTool({ name: request.tool, arguments: request.input }, undefined, { signal });
    const content = Array.isArray(response.content)
      ? response.content.flatMap((block) =>
          block.type === "text" && typeof block.text === "string" ? [block.text] : [],
        )
      : [];
    const message = mask(content.join("\n") || JSON.stringify(response.structuredContent ?? {}));
    return { text: message.slice(0, 100_000), isError: !!response.isError };
  } catch (error) {
    if (error instanceof RunnerError) throw error;
    // The SDK can put stderr, server output and environment values in the diagnostic.
    throw new RunnerError(
      "bad_request",
      signal.aborted ? "The MCP operation ended." : "The configuration server did not answer. Check its setup.",
    );
  } finally {
    signal.removeEventListener("abort", cancel);
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}
