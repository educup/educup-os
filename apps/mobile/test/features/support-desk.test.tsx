import { expect, test } from "bun:test";
import { caseId, inboxId, sampleSupport } from "../../../web/test/fakes/support";
import { on, press, pressable, pull, show, type } from "../render";

const { SupportScreen } = await import("../../src/features/support/SupportScreen");
async function start(direct = true) {
  const calls: ReturnType<typeof sampleSupport>["calls"][] = [];
  await show(<SupportScreen account={inboxId} externalId={direct ? caseId : undefined} />, {
    server(api) {
      calls.push(sampleSupport(api).calls);
    },
  });
  if (!calls[0]) throw Error("Missing support fixture");
  return calls[0];
}
test("a phone reply is reviewed against the exact account before reaching the customer", async () => {
  const calls = await start();
  await type("Reply", "A copy is in your receipts.");
  await press("Review · Reply");
  expect(on().getByText("A copy is in your receipts.")).toBeTruthy();
  expect(calls.some((v) => v.path === "execute")).toBe(false);
  await press(/^Send to customer/);
  expect(calls.filter((v) => v.path === "execute").map((v) => v.connection)).toEqual([inboxId]);
});
test("phone navigation keeps a pending reply away from team chat and other cases", async () => {
  const calls = await start(false);
  await press(/Missing course receipt/);
  await type("Reply", "First case only");
  await press("Destination");
  await press("Team chat");
  await type("Team chat", "Check the purchase first");
  await press("Post in team chat");
  expect(calls.some((v) => v.path === "review" || v.path === "execute")).toBe(false);
  await press("Inbox");
  await press(/Reset my progress/);
  expect(on().queryByDisplayValue("First case only")).toBeNull();
  expect(pressable("Post in team chat")).toBeFalsy();
  await press("Inbox");
  await press(/Missing course receipt/);
  await type("Team chat", "Internal note after reopening");
  expect(pressable("Post in team chat")).toBeTruthy();
  expect(on().queryByDisplayValue("First case only")).toBeNull();
  await press("Destination");
  await press("Reply");
  expect(on().getByDisplayValue("First case only")).toBeTruthy();
  expect(calls.some((v) => v.path === "execute")).toBe(false);
});

test("a newer case cancels a phone review without sending or losing the pending reply", async () => {
  let server!: ReturnType<typeof sampleSupport>;
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      server = sampleSupport(api);
    },
  });
  await type("Reply", "Save this until I review the latest note.");
  await press("Review · Reply");
  expect(pressable(/^Send to customer/)).toBeTruthy();
  const row = server.rows.findIndex((r) => r.externalId === caseId);
  const original = server.rows[row];
  if (!original) throw Error("Missing case");
  server.rows[row] = { ...original, version: original.version + 1 };
  await pull();
  expect(pressable(/^Send to customer/)).toBeFalsy();
  expect(on().getByDisplayValue("Save this until I review the latest note.")).toBeTruthy();
  await press("Refresh conversation");
  expect(on().getByDisplayValue("Save this until I review the latest note.")).toBeTruthy();
  expect(server.calls.some((v) => v.path === "execute")).toBe(false);
});

test("a phone operator without reply access can inspect a suggestion but cannot move it into a reply", async () => {
  await show(<SupportScreen account={inboxId} externalId={caseId} />, {
    server(api) {
      const f = sampleSupport(api);
      f.work.suggestion = { name: "Assistant", at: new Date().toISOString(), text: "Check your receipt." };
      const account = f.account;
      if (!account?.policy) throw Error("Missing policy");
      account.canWrite = false;
      account.policy.grants = ["read", "assist", "chat"];
    },
  });
  await press("Review AI draft");
  expect(on().getByText("Check your receipt.")).toBeTruthy();
  expect(pressable("Replace the reply draft")).toBeFalsy();
  await press("Cancel");
  await press("Team chat");
  expect(on().queryByDisplayValue("Check your receipt.")).toBeNull();
});
