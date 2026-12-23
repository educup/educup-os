import { afterEach, beforeEach, expect, test } from "bun:test";
import { countQueries } from "@agenteschat/db";
import { createToolGateway, getSandboxSettings, type ToolContext, type ToolDefinition, type ToolSource } from "../src";
import { type Fixture, setup } from "./fixtures";

/** Which sources a call asks for its tool, and what they ask alike. */

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

const tool = (name: string, said: string): ToolDefinition => ({
  name,
  description: name,
  scope: "",
  inputSchema: { type: "object", properties: {} },
  execute: async () => ({ content: said }),
});

/** A source that counts the times it is asked. */
function source(name: string, tools: () => ToolDefinition[], mayList?: (name: string) => boolean) {
  const asked = { times: 0 };
  const made: ToolSource = {
    name,
    ...(mayList ? { mayList } : {}),
    tools: async () => {
      asked.times++;
      return tools();
    },
  };
  return { asked, made };
}

const context = (): ToolContext => ({
  db: f.db,
  orgId: f.org.id,
  agentId: f.agent.id,
  channelId: f.general.id,
  threadRootId: crypto.randomUUID(),
  runId: "",
  triggerMessageId: crypto.randomUUID(),
});

const said = async (gateway: ReturnType<typeof createToolGateway>, name: string) => {
  const result = await gateway.invoke(context(), { toolUseId: crypto.randomUUID(), name, input: {} });
  return result.type === "result" ? result.output.content : result.type;
};

test("a call asks only the sources its tool can come from, and every one when none has it", async () => {
  const mine = source(
    "mine",
    () => [tool("mine_read", "mine")],
    (n) => n.startsWith("mine_"),
  );
  const other = source(
    "other",
    () => [tool("other_read", "other")],
    (n) => n.startsWith("other_"),
  );
  const open = source("open", () => [tool("open_read", "open")]);
  const gateway = createToolGateway({ sources: [mine.made, other.made, open.made] });
  expect(await said(gateway, "mine_read")).toBe("mine");
  expect([mine.asked.times, other.asked.times, open.asked.times]).toEqual([1, 0, 1]);
  expect(await said(gateway, "open_read")).toBe("open");
  expect([mine.asked.times, other.asked.times, open.asked.times]).toEqual([1, 0, 2]);
  // No such tool: what else there is takes them all.
  expect(await said(gateway, "nothing_like_it")).toContain("nothing_like_it");
  expect(other.asked.times).toBeGreaterThan(0);
  expect((await gateway.list(context())).map((t) => t.name)).toEqual(["mine_read", "open_read", "other_read"]);
});

test("a source that lists a name it said it never does is asked about every name after it", async () => {
  const wrong = source(
    "wrong",
    () => [tool("strange", "found")],
    (n) => n.startsWith("wrong_"),
  );
  const gateway = createToolGateway({ sources: [wrong.made] });
  await gateway.list(context());
  expect(await said(gateway, "strange")).toBe("found");
  const [listed] = await gateway.bySource(context());
  expect(listed?.strays).toEqual(["strange"]);
});

test("what several sources ask alike is asked once for a list, and again for the next", async () => {
  const reads = () => ({ name: crypto.randomUUID(), tools: async () => [await getSandboxSettings(f.db, f.org.id)] });
  const asks = (n: number) =>
    createToolGateway({
      sources: Array.from({ length: n }, (_, i): ToolSource => {
        const { name, tools } = reads();
        return { name, tools: async () => (await tools()) && [tool(`t${i}`, "")] };
      }),
    });
  const [one, five] = [asks(1), asks(5)];
  const alone = await countQueries(() => one.list(context()));
  const together = await countQueries(() => five.list(context()));
  expect(together.queries).toBe(alone.queries);
  const twice = await countQueries(async () => {
    await five.list(context());
    await five.list(context());
  });
  expect(twice.queries).toBe(2 * alone.queries);
});
