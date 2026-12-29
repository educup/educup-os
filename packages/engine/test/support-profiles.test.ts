import { expect, test } from "bun:test";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { savePreference } from "../src/support-desk/collaboration";
import { reviewEscalation } from "../src/support-desk/escalation";
import { executeOperation, reviewOperation } from "../src/support-desk/operations";
import { searchQueue, workload } from "../src/support-desk/queue";
import { supportFixture } from "./support-desk.fixture";

test("an operator can tag without permission to modify tickets or view team metrics and a removed right invalidates a prepared write", async () => {
  const { deps, actor, second, remote, policy, activate, sync, close } = await supportFixture();
  try {
    const [lead, person] = policy.settings.mappings;
    if (!lead || !person) throw Error();
    Object.assign(lead, { deskRole: "supervisor", rights: deskRights });
    Object.assign(person, { deskRole: "operator", rights: ["tagCases", "publishView"], useSharedSender: true });
    await expect(activate()).rejects.toThrow();
    person.grants = person.grants.filter((g) => g !== "bulk");
    await activate();
    await sync();
    await sync();
    expect((await searchQueue(deps, second, { view: "tickets" })).items.length).toBe(3);
    expect((await workload(deps, actor)).rows.length).toBeGreaterThan(0);
    await expect(workload(deps, second)).rejects.toThrow();
    const action = (kind: string, params: object = {}, externalId = "101") => ({
      id: crypto.randomUUID(),
      externalId,
      version: 1,
      action: { kind, ...params },
    });
    const tag = action("tag", { id: "green" });
    const review = await reviewOperation(deps, second, tag);
    for (const req of [
      action("ticket", { stateId: "2" }, "ticket:102"),
      action("note", { body: "new" }, "ticket:102"),
      action("reply", { body: "hello" }, "ticket:102"),
      action("contact", { id: "42", name: "Change" }),
      action("create", { typeId: "20", title: "Case", description: "Not allowed" }),
      { ...action("close"), bulk: true },
    ])
      await expect(reviewOperation(deps, second, req)).rejects.toThrow();
    expect(
      await savePreference(deps, second, {
        kind: "view",
        shared: true,
        key: crypto.randomUUID(),
        data: { name: "Follow up", favorite: false, filters: { state: "open" } },
      }),
    ).toEqual({ saved: true });
    await expect(
      reviewEscalation(
        deps,
        { ...second, externalId: "101", version: 1 },
        { kind: "task", title: "Check", body: "For review" },
      ),
    ).rejects.toThrow();
    Object.assign(person, { rights: operatorRights.filter((v) => v !== "tagCases") });
    await activate();
    await expect(executeOperation(deps, second, tag, review.confirmation)).rejects.toThrow();
    expect(remote.writes).toHaveLength(0);
    expect((await reviewOperation(deps, second, action("ticket", { stateId: "2" }, "ticket:102"))).shared).toBe(true);
    await expect(
      reviewOperation(deps, second, action("contact", { id: "42", fields: { key: "new" } })),
    ).rejects.toThrow();
    Object.assign(person, { rights: ["mergeCases"] });
    await expect(activate()).rejects.toThrow();
  } finally {
    await close();
  }
});
