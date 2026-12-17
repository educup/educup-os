import { expect, test } from "bun:test";
import { createAgent, enableCaches } from "../src";
import { caches } from "../src/cache";
import { channelActivityForViewers } from "../src/personal-agents/activity";
import { setup } from "./fixtures";

test("live workspace events reuse scope, but a cached personal owner never authorizes a viewer", async () => {
  const f = await setup();
  try {
    const personal = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Private", handle: "private-helper", scope: "personal" },
      { model: "claude-sonnet-5-5" },
    );
    const other = "another-viewer";
    let reads = 0;
    const db = new Proxy(f.db, {
      get(target, key) {
        if (key === "select") reads++;
        return Reflect.get(target, key);
      },
    });
    const project = (agentId: string) =>
      channelActivityForViewers(db, f.org.id, {
        type: "agent.thinking",
        channelId: f.general.id,
        threadId: null,
        agentId,
        runId: null,
      });
    enableCaches();
    await project(f.agent.id);
    reads = 0;
    expect((await project(f.agent.id))(other)).not.toBeNull();
    expect(reads).toBe(0);
    caches.agents.set(`${f.org.id}:${personal.id}`, { ...personal, ownerUserId: other });
    const view = await project(personal.id);
    expect(view(other)).toBeNull();
    expect(view(f.owner.id)).not.toBeNull();
    expect(reads).toBe(1);
  } finally {
    enableCaches(false);
    await f.close();
  }
});
