import { schema } from "@agenteschat/db";
import { createAgent, insertMessage } from "../src";
import { absorb } from "../src/personal-agents/provenance";
import type { Fixture } from "./fixtures";

/** A run of `ownerId`'s own agent that reached something private and kept only them: what it writes is held to them. */
export async function heldRun(f: Fixture, ownerId: string) {
  const agent = await createAgent(
    f.db,
    ownerId,
    f.org.id,
    { name: "Own", handle: "own", scope: "personal" },
    { model: "claude-sonnet-5-5" },
  );
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: ownerId },
    body: "x",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  await absorb(f.db, f.org.id, run.id, { audience: [ownerId], reached: true });
  return run.id;
}
