import { expect, test } from "bun:test";
import { mayStopRun } from "../src/features/chat/logic";

test("only the person requesting an external wake can interrupt it", () => {
  const who = { meId: "me", agentOwnerId: "me", manageAgents: true, messages: [] };
  const run = { agentId: "agent", threadId: "thread", external: true as const, triggerMessageId: "m1" };
  expect(mayStopRun(run, who)).toBe(false);
  expect(mayStopRun({ ...run, requesterUserId: "another" }, who)).toBe(false);
  expect(mayStopRun({ ...run, requesterUserId: "me" }, who)).toBe(true);
});
