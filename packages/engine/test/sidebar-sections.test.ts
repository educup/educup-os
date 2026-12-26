import { afterEach, beforeEach, expect, test } from "bun:test";
import { mySidebarView, SIDEBAR_BLOCKS, setMySidebarView, sidebarBlocksOf, sidebarViewOf } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

test("a view saved without Favoritos, sections or hidden agents (an app built before them) keeps the stored ones", async () => {
  await setMySidebarView(f.db, f.org.id, f.owner.id, {
    favorites: ["agent:a1", "channel:c1", "nope:x", "agent:a1"],
    sections: [
      { id: "s1", name: "  Vendas  ", channelIds: ["c2", "agent:a1", "c3"] },
      { id: "s2", name: "Repete", channelIds: ["c3"] },
      { id: "s3", name: "", channelIds: ["c4"] },
    ],
    dms: "recent",
    hiddenAgents: ["a2", "a2", "a3"],
  });
  const saved = await setMySidebarView(f.db, f.org.id, f.owner.id, {
    agentSort: "mine",
    pins: null,
  });
  expect(saved).toEqual({
    agentSort: "mine",
    pins: null,
    favorites: ["agent:a1", "channel:c1"],
    sections: [{ id: "s1", name: "Vendas", channelIds: ["c2", "agent:a1", "c3"] }],
    dms: "recent",
    toolsMode: "list",
    blocks: null,
    hiddenAgents: ["a2", "a3"],
  });
  expect(await mySidebarView(f.db, f.org.id, f.owner.id)).toEqual(saved);
});

test("one panel (ADR 0310): a view saved before it reads as tools in rows and the default block order", () => {
  const old = sidebarViewOf({ agentSort: "workspace", pins: null, favorites: ["agent:a1"], dms: "all" });
  expect(old.toolsMode).toBe("list");
  expect(old.blocks).toBeNull();
  expect(sidebarViewOf({ toolsMode: "grid", blocks: "tools" })).toMatchObject({ toolsMode: "list", blocks: null });
  expect(sidebarViewOf({ toolsMode: "compact" }).toolsMode).toBe("compact");
});

test("a stored block order keeps the known blocks once and puts a missing one back in its default place", () => {
  // Each missing block right after the one it follows by default: Outros canais after Mensagens diretas.
  expect(sidebarBlocksOf(["dms", "tools", "dms", "nope", "channels"])).toEqual([
    "dms",
    "others",
    "tools",
    "favorites",
    "channels",
    "alerts",
  ]);
  expect(sidebarBlocksOf([...SIDEBAR_BLOCKS].reverse())).toEqual([...SIDEBAR_BLOCKS].reverse());
  expect(sidebarBlocksOf([])).toEqual([...SIDEBAR_BLOCKS]);
});

test("the tools' mode and the block order are kept across saves that leave them out", async () => {
  await setMySidebarView(f.db, f.org.id, f.owner.id, {
    toolsMode: "section",
    blocks: ["favorites", "channels", "tools", "alerts", "dms", "others"],
  });
  const saved = await setMySidebarView(f.db, f.org.id, f.owner.id, { dms: "recent" });
  expect(saved.toolsMode).toBe("section");
  expect(saved.blocks).toEqual(["favorites", "channels", "tools", "alerts", "dms", "others"]);
  expect((await setMySidebarView(f.db, f.org.id, f.owner.id, { blocks: null })).blocks).toBeNull();
});

test("favorite operations preserve other devices' changes and stale moves cannot resurrect removed rows", async () => {
  const save = (key: string, action: "add" | "remove" | "move") =>
    setMySidebarView(f.db, f.org.id, f.owner.id, {}, { action, key }, "mobile");
  await Promise.all([save("agent:a", "add"), save("channel:c", "add")]);
  expect((await mySidebarView(f.db, f.org.id, f.owner.id)).favorites?.sort()).toEqual(["agent:a", "channel:c"]);
  await save("agent:a", "remove");
  await save("agent:a", "move");
  expect((await save("channel:c", "add")).favorites).toEqual(["channel:c"]);
  expect((await save("channel:c", "remove")).favorites).toEqual([]);
});
