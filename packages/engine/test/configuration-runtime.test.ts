import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { addChannelMember, insertMessage, openPersonAgentDm } from "../src";
import * as config from "../src/configuration";
import { ensurePersonalAudience, lockAudience } from "../src/personal-agents/reach";
import { manageSharing } from "../src/personal-agents/sharing";
import { deliverSharing } from "../src/personal-agents/sharing-delivery";
import { addMember, type Fixture, makePersonal, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});
const packageFile = Buffer.from(
  JSON.stringify({
    files: [
      { path: "SKILL.md", content: "---\nname: reports\ndescription: Write reports.\n---\n\nConsult the glossary." },
      { path: "references/terms.md", content: "Terms for the owner." },
      { path: "scripts/start.sh", content: "echo unused" },
    ],
  }),
);
const defaults = Buffer.from(
  JSON.stringify({ files: [{ path: "INSTRUCTIONS.md", content: "Write short messages." }] }),
);
async function setupOwner(shared = false, mode: config.ResourcePolicy["sharing"] = "private") {
  f = await setup();
  const { db, agent, owner, org } = f;
  const agentId = agent.id;
  const orgId = org.id;
  const who = { orgId, userId: owner.id };
  const deps = { db, blobs: f.artifactDeps.blobs };
  const reader = await addMember(db, orgId, "member", "Reader");
  await makePersonal(db, agentId, owner.id);
  const channelId = shared ? f.general.id : (await openPersonAgentDm(db, orgId, owner.id, agentId)).id;
  if (shared) await addChannelMember(db, owner.id, orgId, channelId, { userId: reader.id });
  if (shared)
    await manageSharing(db, undefined, owner.id, { orgId, agentId }, "policy", {
      policy: { mode: "anywhere", channelIds: [] },
      overrides: {},
      revision: 0,
    });
  await db
    .insert(schema.agentScopes)
    .values({ agentId, orgId, scope: "skills:read", grantedByUserId: owner.id })
    .onConflictDoNothing();
  const { id } = await config.createConfigurationSource(deps, who, { name: "Example" });
  const auth = {
    token: (await config.issueConfigurationToken(deps, who, id, { scopes: config.configScopes })).token ?? "",
  };
  const plan = await config.planConfiguration(deps, id, auth, {
    baseRevision: 0,
    revision: "once",
    schemaVersion: "1.0",
    mode: "snapshot",
    resources: [
      { kind: "skill", id: "report", digest: config.hashBytes(packageFile) },
      { kind: "instructions", id: "writing", digest: config.hashBytes(defaults) },
    ],
  });
  for (const bytes of [packageFile, defaults]) {
    await config.stageConfiguration(deps, id, auth, {
      planId: plan.planId,
      digest: config.hashBytes(bytes),
      content: bytes.toString("base64"),
    });
  }
  await config.applyConfiguration(
    deps,
    id,
    auth,
    { planId: plan.planId, manifestDigest: plan.manifestDigest, baseRevision: 0 },
    "one",
  );
  const catalog = await config.getConfigurationBinding(deps, who, id, agentId);
  const skill = catalog.resources.find((r) => r.kind === "skill");
  if (!skill) throw new Error("Missing resource");
  const update = (preferences: unknown) =>
    config.setConfigurationBinding(deps, who, id, agentId, { baseRevision: 1, preferences });
  const setPolicy = (sharing: config.ResourcePolicy["sharing"], trustedChannels: string[] = []) =>
    config.updateConfigurationSource(deps, who, id, { policy: { sharing, trustedChannels } });
  if (mode !== "private") await setPolicy(mode, mode === "trusted" ? [channelId] : []);
  const trigger = await insertMessage(db, {
    orgId,
    channelId,
    author: { type: "person", userId: owner.id },
    body: "@" + agent.handle + " report",
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId,
      triggerMessageId: trigger.id,
      threadRootId: trigger.id,
      trigger: shared ? "mention" : "dm",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("Missing run");
  await ensurePersonalAudience(db, run);
  const invocation = { orgId, agentId, runId: run.id };
  const prompt = () => config.configurationPrompt(deps, invocation, true);
  const send = () =>
    db.transaction(async (tx) => {
      await lockAudience(tx, orgId);
      return deliverSharing(tx, run, trigger.id, "from the procedure");
    });
  return { db, deps, who, id, agentId, invocation, prompt, update, catalog, skill, reader, setPolicy, channelId, send };
}
test("explicit inheritance, per-resource disable, private guidance and progressive file reads", async () => {
  const { db, deps, who, id, agentId, invocation, prompt, update, catalog, skill, reader } = await setupOwner();
  expect(catalog.resources.every((r) => r.availability === "disabled")).toBe(true);
  expect(await prompt()).toEqual({ skills: [], guidance: "" });
  await expect(config.getConfigurationBinding(deps, { ...who, userId: reader.id }, id, agentId)).rejects.toMatchObject({
    code: "not_found",
  });
  await update({ inherit: ["skill", "instructions"] });
  const context = await prompt();
  expect(context.skills.map((s) => s.name)).toEqual(["reports"]);
  expect(context.guidance).toContain("Write short messages.");
  expect(JSON.stringify(context)).not.toContain("Consult the glossary");
  expect(await config.configuredSkill(deps, invocation, "reports")).toContain("Consult the glossary.");
  expect(await config.configuredSkill(deps, invocation, "reports", "references/terms.md")).toBe("Terms for the owner.");
  expect(await config.configuredSkill(deps, invocation, "reports", "scripts/start.sh")).toBeNull();
  await update({ inherit: ["skill"], overrides: { [skill.resourceId]: { mode: "disabled" } } });
  expect(await prompt()).toEqual({ skills: [], guidance: "" });
  await update({ inherit: ["skill"] });
  await db.update(schema.agentRuns).set({ status: "canceled" }).where(eq(schema.agentRuns.id, invocation.runId));
  expect(await config.configuredSkill(deps, invocation, "reports")).toBeUndefined();
});
test("a private source gives no metadata to a channel, including when agent policy allows sharing", async () => {
  const { prompt, update, setPolicy, channelId } = await setupOwner(true);
  await update({ inherit: ["skill", "instructions"] });
  expect(await prompt()).toEqual({ skills: [], guidance: "" });
  await setPolicy("trusted", [crypto.randomUUID()]);
  expect(await prompt()).toEqual({ skills: [], guidance: "" });
  await setPolicy("trusted", [channelId]);
  expect((await prompt()).skills).toHaveLength(1);
});
test("mixed restrictions keep the most restrictive destination, preview once and recheck revocation", async () => {
  const { db, who, agentId, prompt, skill, send, update, channelId } = await setupOwner(true, "anywhere");
  await update({
    inherit: ["instructions"],
    overrides: { [skill.resourceId]: { mode: "allow", policy: { sharing: "ask" } } },
  });
  expect((await prompt()).skills).toHaveLength(1);
  const first = await send();
  expect(first?.body).not.toContain("from the procedure");
  expect((await send())?.id).toBe(first?.id);
  const pending = await db.select().from(schema.sharingDecisions);
  expect(pending.length).toBe(1);
  expect(pending[0]).toMatchObject({ ownerId: who.userId, agentId, status: "pending", channelId });
});
test("changing a grant after a shared read prevents public delivery", async () => {
  const { prompt, send, update, db, channelId } = await setupOwner(true, "anywhere");
  await update({ inherit: ["skill"] });
  expect((await prompt()).skills.length).toBe(1);
  await update({});
  const result = await send();
  expect(result?.body).not.toContain("from the procedure");
  const sent = await db.select().from(schema.messages).where(eq(schema.messages.channelId, channelId));
  expect(sent.some((m) => m.body.includes("from the procedure"))).toBe(false);
});

test("an unreviewed addition cannot start reaching an inheriting agent between planning and apply", async () => {
  const { deps, id, who, reader, update, agentId } = await setupOwner();
  expect((await config.configurationAgents(deps, who, id)).items.map((a) => a.id)).toContain(agentId);
  await expect(config.configurationAgents(deps, { ...who, userId: reader.id }, id)).rejects.toMatchObject({
    code: "not_found",
  });
  const auth = {
    token: (await config.issueConfigurationToken(deps, who, id, { scopes: config.configScopes })).token ?? "",
  };
  const plan = await config.planConfiguration(deps, id, auth, {
    mode: "delta",
    revision: "add",
    baseRevision: 1,
    schemaVersion: "1.0",
    resources: [{ id: "extra", kind: "instructions", digest: config.hashBytes(defaults) }],
  });
  expect(plan.requiredApprovals).toHaveLength(0);
  await update({ inherit: ["instructions"] });
  const input = { planId: plan.planId, manifestDigest: plan.manifestDigest };
  const apply = () => config.applyConfiguration(deps, id, auth, { ...input, baseRevision: 1 }, "add-inherited");
  await expect(apply()).rejects.toMatchObject({ code: "approval_required" });
  expect(await config.inspectPlan(deps, who, id, plan.planId)).toMatchObject({
    requiredApprovals: [{ reason: "inherited_content" }],
  });
  await config.reviewConfiguration(deps, who, id, input);
  expect(await apply()).toMatchObject({ revision: 2 });
});
