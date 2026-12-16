import { expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
