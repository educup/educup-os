/** A dependency-free client for the local leave fixture. Use the server test to mint the three disposable keys. */
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { verifyEvent } from "./webhook";

const endpoint = process.env.APPS_EXAMPLE_ENDPOINT ?? "";
assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/apps\/[a-f0-9-]{36}$/);
const version = "2025-06-18";
let nextId = 0;
const send = async (token: string, method: string, params: object = {}) => {
  const notification = method.startsWith("notifications/");
  const id = notification ? undefined : ++nextId;
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + token,
      ...(method === "initialize" ? {} : { "MCP-Protocol-Version": version }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (res.status === 401) return null;
  assert.ok(res.ok, "HTTP " + res.status);
  if (notification) return {};
  const rpc = await res.json();
  assert.equal(rpc.id, id);
  assert.ok(!rpc.error, "RPC error");
  return rpc.result;
};
async function connect(token: string) {
  const greeting = await send(token, "initialize", {
    protocolVersion: version,
    capabilities: {},
    clientInfo: { name: "leave-example", version: "1.0.0" },
  });
  assert.equal(greeting.protocolVersion, version);
  await send(token, "notifications/initialized");
  const tools = await send(token, "tools/list");
  const names = tools.tools.map((t: { name: string }) => t.name);
  const call = (name: string, args: object = {}) => send(token, "tools/call", { name, arguments: args });
  return { names, call };
}
const writer = await connect(process.env.APPS_EXAMPLE_WRITER ?? "");
assert.ok(writer.names.includes("request_leave") && !writer.names.includes("files_read"));
const read = async () => {
  const result = await writer.call("list_requests");
  assert.ok(!result.isError);
  return result.structuredContent.result.items.length;
};
const count = await read();
const input = { title: "Example time off", days: 1, requestKey: randomUUID() };
const first = await writer.call("request_leave", input);
assert.equal(first.structuredContent.status, "approval");
const again = await writer.call("request_leave", input);
assert.equal(again.structuredContent.receiptId, first.structuredContent.receiptId);
assert.equal(await read(), count, "a pending write did not change business data");
assert.ok((await writer.call("request_leave", { ...input, days: 2 })).isError);
const reader = await connect(process.env.APPS_EXAMPLE_READER ?? "");
assert.ok(!reader.names.includes("request_leave"));
assert.ok((await reader.call("request_leave", { ...input, requestKey: randomUUID() })).isError);
assert.equal(await send(process.env.APPS_EXAMPLE_EXPIRED ?? "", "tools/list"), null);
const { body, headers, secret } = JSON.parse(process.env.APPS_EXAMPLE_SIGNED ?? "{}");
verifyEvent(secret, headers, Buffer.from(body));
assert.throws(() => verifyEvent(secret, headers, Buffer.from(body + " ")));
assert.throws(() => verifyEvent(secret, headers, Buffer.from(body), Date.now() + 600000));
console.log("read / pending / retry / changed / denied / expired / signature OK");
