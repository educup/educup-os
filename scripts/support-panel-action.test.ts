import { expect, test } from "bun:test";
import { claimPanelAction, type PanelAction, panelActionDigest } from "../packages/engine/src/connectors/panel-action";
import { setupDom } from "../packages/ui/testing/dom";

setupDom();
test("a button and assistant use the same exact single-use simulated action", async () => {
  const scope = {
    version: 1 as const,
    orgId: "org",
    installationId: "install",
    connectionId: "account",
    resource: "case/1",
    audience: "staff",
    revision: "v1",
  };
  const action: PanelAction = {
    binding: scope,
    operatorId: "operator",
    assistantId: null,
    tool: "simulate",
    destination: "fixture",
    arguments: { item: "A" },
    expiresAt: 500,
  };
  let current = scope;
  let permitted = true;
  let now = 100;
  const approvals = new Map<string, string>();
  const audit: Array<{ operatorId: string; assistantId: string | null; reviewerId: string }> = [];
  const effects: string[] = [];
  const host = {
    now: () => now,
    resolve: async () => (permitted ? current : null),
    claim: async (id: string, digest: string) => {
      if (approvals.get(id) !== digest) return null;
      approvals.delete(id);
      if (id === "revoked") permitted = false;
      return { reviewerId: "reviewer" };
    },
  };
  const approve = (id: string, a: PanelAction) => approvals.set(id, panelActionDigest(a));
  const execute = async (id: string, a: PanelAction, signal?: AbortSignal) => {
    const grant = await claimPanelAction(host, id, a, signal);
    audit.push({
      operatorId: grant.action.operatorId,
      assistantId: grant.action.assistantId,
      reviewerId: grant.reviewerId,
    });
    effects.push(grant.action.arguments.item as string);
  };
  const button = document.createElement("button");
  const requests: Promise<void>[] = [];
  button.onclick = () => {
    requests.push(execute("direct", action));
  };
  approve("direct", action);
  button.click();
  button.click();
  const results = await Promise.allSettled(requests);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(effects).toEqual(["A"]);
  const assistant = { ...action, assistantId: "assistant" };
  approve("delegated", assistant);
  for (const mutation of [
    { operatorId: "another" },
    { assistantId: null },
    { tool: "other" },
    { destination: "other" },
    { arguments: { item: "B" } },
    { expiresAt: 999 },
  ]) {
    await expect(execute("delegated", { ...assistant, ...mutation })).rejects.toThrow();
  }
  current = { ...scope, resource: "case/2" };
  await expect(execute("delegated", assistant)).rejects.toThrow();
  current = scope;
  permitted = false;
  await expect(execute("delegated", assistant)).rejects.toThrow();
  permitted = true;
  await expect(execute("delegated", assistant, AbortSignal.abort())).rejects.toThrow();
  now = 500;
  await expect(execute("delegated", assistant)).rejects.toThrow();
  now = 101;
  approve("revoked", assistant);
  await expect(execute("revoked", assistant)).rejects.toThrow();
  permitted = true;
  await expect(execute("revoked", assistant)).rejects.toThrow();
  await execute("delegated", assistant);
  expect(effects).toEqual(["A", "A"]);
  expect(audit).toEqual([
    { operatorId: "operator", assistantId: null, reviewerId: "reviewer" },
    { operatorId: "operator", assistantId: "assistant", reviewerId: "reviewer" },
  ]);
});
