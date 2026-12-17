import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// A provider-free protocol experiment. The harness injects principals and reviewer
// decisions. No token parsing, persistent receipt store or network listener.
test("leave tools bind an exact decision and recheck the principal on every call", async () => {
  const resource = "/mcp/apps/leave";
  const member = { org: "one", resource, actor: "employee", agent: "agent", expires: 200, active: true };
  const grants = new Set<string>();
  const receipts = new Map<string, string>();
  let balance = 10;
  let revision = "v1";
  const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });
  const decision = (principal: typeof member, days: number) =>
    JSON.stringify([
      principal.org,
      principal.resource,
      principal.actor,
      principal.agent,
      "live",
      revision,
      "request_leave",
      days,
    ]);
  async function connect(principal: typeof member) {
    const server = new McpServer({ name: "leave", version: "1" });
    const allowed = () =>
      principal.active &&
      principal.expires > 100 &&
      principal.org === "one" &&
      principal.resource === resource &&
      principal.actor === "employee";
    server.registerTool("get_balance", {}, async () => (allowed() ? reply(String(balance)) : reply("denied", true)));
    server.registerTool(
      "request_leave",
      { inputSchema: { days: z.number().int().min(1).max(10) } },
      async ({ days }) => {
        if (!allowed()) return reply("denied", true);
        const key = decision(principal, days);
        const receipt = receipts.get(key);
        if (receipt) return reply(receipt);
        if (!grants.delete(key)) return reply("approval_required", true);
        balance -= days;
        const id = crypto.randomUUID();
        receipts.set(key, id);
        return reply(id);
      },
    );
    const [local, remote] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: principal.agent, version: "1" });
    await server.connect(remote);
    await client.connect(local);
    return client;
  }
  const peer = { ...member, agent: "other" };
  const first = await connect(member);
  const second = await connect(peer);
  const read = (client: Client) => client.callTool({ name: "get_balance", arguments: {} });
  const write = (client: Client, days: number) => client.callTool({ name: "request_leave", arguments: { days } });
  try {
    expect((await first.listTools()).tools.map((t) => t.name).sort()).toEqual(["get_balance", "request_leave"]);
    expect((await read(first)).content).toEqual(reply("10").content);
    expect((await write(first, 2)).isError).toBe(true);
    grants.add(decision(member, 2));
    expect((await write(second, 2)).isError).toBe(true);
    expect((await write(first, 3)).isError).toBe(true);
    revision = "v2";
    expect((await write(first, 2)).isError).toBe(true);
    grants.add(decision(member, 2));
    const [a, b] = await Promise.all([write(first, 2), write(first, 2)]);
    expect(a.isError).toBe(false);
    expect(a.content).toEqual(b.content);
    expect((await read(second)).content).toEqual(reply("8").content);
    for (const change of [
      { org: "two" },
      { resource: "/mcp/apps" },
      { resource: "/mcp" },
      { expires: 100 },
      { active: false },
    ]) {
      Object.assign(peer, member, change);
      expect((await read(second)).isError).toBe(true);
      expect((await write(second, 2)).isError).toBe(true);
    }
    expect(balance).toBe(8);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});
