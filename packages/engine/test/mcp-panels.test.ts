import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { receiptServer, uri as sample } from "../scripts/support-panel.fixture";
import { mcpSessionOver } from "../src/connectors/mcp";
import { openPanel, type PanelInstallation, PanelSlot } from "../src/connectors/panels";

const uri = "ui://fixture/contact.html";
const installation: PanelInstallation = {
  orgId: "org",
  connectionId: "account",
  installationId: "fixture",
  version: 1,
  resource: "conversation/a",
  resourceUri: uri,
  audience: "operators",
  revision: "1",
  entry: "contact",
  fields: ["display"],
  tools: ["contact", "detail", "internal"],
};

test("discover an unlisted view and call only its authorized read tool without a model", async () => {
  const server = new McpServer({ name: "fixture", version: "1" });
  for (const [name, visibility] of [
    ["contact", undefined],
    ["detail", ["app"]],
    ["internal", ["model"]],
    ["bad", ["unknown"]],
  ] as const) {
    server.registerTool(
      name,
      { annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: uri, visibility } } },
      () => ({
        content: [{ type: "text", text: "Synthetic" }],
        structuredContent: { display: "Synthetic", privateField: "omitted" },
      }),
    );
  }
  server.registerResource("contact", uri, {}, () => ({
    contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<main>Fixture</main>" }],
  }));
  const [client, host] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  const session = await mcpSessionOver(client, undefined, true, true);
  try {
    expect((await session.listTools()).map((t) => t.name)).toEqual(["contact", "internal"]);
    const result = await openPanel(session, installation, {}, () => Promise.resolve(installation));
    expect(result.html).toBe("<main>Fixture</main>");
    expect(result.tools).toEqual(["contact", "detail"]);
    expect(result.result.content).toBe("");
    expect(result.result.data).toEqual({ display: "Synthetic" });
    await expect(
      openPanel(session, { ...installation, entry: "internal" }, {}, async () => installation),
    ).rejects.toThrow();
  } finally {
    await session.close();
    await server.close();
  }
});

test("discard late account responses and recheck operator access before delivery", async () => {
  const slot = new PanelSlot();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let closed = 0;
  let revoked = false;
  const connect = async (binding: PanelInstallation) => ({
    listTools: async () => [],
    panel: {
      list: async () => [
        { name: "contact", inputSchema: {}, readOnlyHint: true, ui: { model: false, app: true, resourceUri: uri } },
      ],
      read: async () => "<main/>",
    },
    callTool: async () => {
      if (binding === installation) {
        started.resolve();
        await release.promise;
      }
      return { isError: false, content: binding.resource };
    },
    close: async () => {
      closed++;
    },
  });
  const first = slot.load(installation, {}, connect, async () => installation);
  await started.promise;
  const next = { ...installation, allowText: true, connectionId: "other", resource: "conversation/b" };
  const second = await slot.load(next, {}, connect, async () => next);
  expect(second.result.content).toBe(next.resource);
  release.resolve();
  await expect(first).rejects.toThrow();
  expect(closed).toBe(2);
  await expect(
    slot.load(
      next,
      {},
      async (b) => ({
        ...(await connect(b)),
        close: async () => {
          revoked = true;
        },
      }),
      async () => (revoked ? null : next),
    ),
  ).rejects.toThrow("Panel unavailable");
  await expect(slot.load(next, {}, connect, async () => ({ ...next, revision: "2" }))).rejects.toThrow(
    "Panel unavailable",
  );
});

test("a view can request only authorized app reads with server-bound arguments", async () => {
  const slot = new PanelSlot();
  const calls: string[] = [];
  let allowed = true;
  const session = async () => ({
    listTools: async () => [],
    panel: {
      list: async () =>
        ["contact", "detail", "internal", "write"].map((name) => ({
          name,
          inputSchema: {},
          readOnlyHint: name !== "write",
          ui: { model: true, app: name !== "internal", resourceUri: uri },
        })),
      read: async () => "<main/>",
    },
    callTool: async (name: string, args: Record<string, unknown>) => {
      calls.push(name);
      expect(args).toEqual({ id: "server" });
      if (name === "detail" && calls.length > 2) allowed = false;
      return { isError: false, content: "hidden", data: { display: "visible", email: "private" } };
    },
    close: async () => {},
  });
  const binding = { ...installation, tools: ["contact", "detail", "internal", "write"] };
  const resolve = async () => (allowed ? binding : null);
  const panel = await slot.load(binding, { id: "server" }, session, resolve);
  expect(await panel.read("detail")).toEqual({ content: "", data: { display: "visible" } });
  await expect(panel.read("internal")).rejects.toThrow();
  await expect(panel.read("write")).rejects.toThrow();
  await expect(panel.read("other")).rejects.toThrow();
  await expect(panel.read("detail")).rejects.toThrow();
  expect(calls).toEqual(["contact", "detail", "detail"]);
  await expect(panel.read("detail")).rejects.toThrow("Panel unavailable");
  expect(calls).toHaveLength(3);
  allowed = true;
  slot.clear();
  await expect(panel.read("detail")).rejects.toThrow();
  expect(calls).toHaveLength(3);
});

test("the published sample works over stdio with only standard metadata and no agent run", async () => {
  const io = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../scripts/support-panel.fixture.ts", import.meta.url))],
  });
  const session = await mcpSessionOver(io, undefined, true, true);
  try {
    expect((await session.listTools()).map((t) => t.name)).toEqual(["receipt_summary", "copy_receipt"]);
    const source = {
      ...installation,
      resourceUri: sample,
      fields: ["receipt"],
      tools: ["receipt_summary", "receipt_detail", "copy_receipt"],
      entry: "receipt_summary",
    };
    const view = await openPanel(session, source, { external_id: "sample-42" }, async () => source);
    expect(view.html).toContain("ui/initialize");
    expect(view.tools).toEqual(["receipt_summary", "receipt_detail"]);
    expect(view.result).toEqual({ content: "", data: { receipt: "R-42" } });
    expect(JSON.stringify(view)).not.toContain("example only");
  } finally {
    await session.close();
  }
});
test("a network, device or custom domain requirement leaves the HTML unavailable", async () => {
  for (const policy of [
    { csp: { connectDomains: ["https://example.org"] } },
    { permissions: { camera: {} } },
    { domain: "https://example.org" },
  ]) {
    const server = receiptServer(policy);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const session = await mcpSessionOver(a, undefined, true, true);
    try {
      if (!session.panel) throw Error("No UI support");
      await expect(session.panel.read(sample)).rejects.toThrow("Unsupported display requirements");
      expect((await session.callTool("receipt_summary", { external_id: "sample-42" })).isError).toBe(false);
    } finally {
      await session.close();
      await server.close();
    }
  }
});
