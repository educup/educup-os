import { expect, test } from "bun:test";
import { deskRights, operatorRights } from "@agenteschat/ui/support-access";
import { preferenceList, savePreference } from "../src/support-desk/collaboration";
import { resources } from "../src/support-desk/detail";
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
test("saved replies and team views stay inside their audience without sending anything", async () => {
  const { actor, second, policy, activate, sync, deps, close, remote } = await supportFixture();
  try {
    const [lead, operator] = policy.settings.mappings;
    if (!lead || !operator) throw Error();
    Object.assign(lead, { deskRole: "supervisor", rights: deskRights, queueIds: ["team:1", "team:2"] });
    Object.assign(operator, {
      deskRole: "operator",
      rights: operatorRights,
      useSharedSender: true,
      grants: operator.grants.filter((g) => g !== "bulk"),
    });
    await activate();
    await sync();
    await sync();
    const draft = {
      kind: "template",
      key: crypto.randomUUID(),
      data: { name: "Receipt", body: "Hi {{user.first_name}}", audience: "team:1" },
    };
    await expect(savePreference(deps, second, draft)).rejects.toThrow();
    await savePreference(deps, actor, draft);
    await savePreference(deps, actor, {
      ...draft,
      key: crypto.randomUUID(),
      data: { ...draft.data, audience: "team:2", body: "Restricted" },
    });
    await savePreference(deps, actor, {
      kind: "view",
      key: crypto.randomUUID(),
      shared: true,
      data: { name: "Credit", audience: "team:2", favorite: false, filters: { state: "all" } },
    });
    expect(await preferenceList(deps, second)).toEqual([]);
    expect(await preferenceList(deps, actor)).toHaveLength(3);
    const here = { ...second, externalId: "101", version: 1 };
    const library = await resources(deps, here, "macros", "receipt");
    expect(library.value).toHaveLength(1);
    expect(library.value?.[0]).toMatchObject({ name: "Receipt", body: "Hi Customer" });
    await savePreference(deps, actor, { kind: "removeTemplate", key: draft.key });
    expect((await resources(deps, here, "macros", "receipt")).value).toHaveLength(0);
    expect(remote.writes).toHaveLength(0);
  } finally {
    await close();
  }
});
