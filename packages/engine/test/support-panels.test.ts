import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import { createAgent, createRole, setMemberRoles } from "../src";
import { reachesAgent } from "../src/audience";
import { CALLER_META_KEY, type McpConnect, type McpTool } from "../src/connectors/mcp";
import {
  assist,
  casePanels,
  configurePanels,
  decidePanel,
  inspectDecision,
  panelActivity,
  panelCatalog,
  readPanel,
  reviewPanel,
} from "../src/support-desk";
import { authorizeCase } from "../src/support-desk/policy";
import { supportFixture } from "./support-desk.fixture";

async function installed(ai = false) {
  const fixture = await supportFixture(ai ? "Ready for a human review.\n[REQUEST REVIEW]" : undefined);
  const { f, deps, actor, second, policy, activate, sync } = fixture;
  const role = await createRole(f.db, actor.userId, actor.orgId, { name: "Verify deliveries" });
  await setMemberRoles(f.db, actor.userId, actor.orgId, second.userId, [role.id]);
  const connectorId = crypto.randomUUID();
  await f.db.insert(schema.connectorConnections).values({
    orgId: actor.orgId,
    id: connectorId,
    connector: "custom:" + connectorId,
    label: "Student records",
    toolPrefix: "records",
    serverUrl: "https://records.example.com/mcp",
    authType: "none",
  });
  const uri = "ui://courses/profile/v1";
  const schemaIn = { type: "object", required: ["external_id"], properties: { external_id: { type: "string" } } };
  const list: McpTool[] = [
    { name: "view", readOnlyHint: true, inputSchema: schemaIn, ui: { resourceUri: uri, model: false, app: true } },
    { name: "summary", readOnlyHint: true, inputSchema: schemaIn },
    { name: "hidden", readOnlyHint: true, inputSchema: schemaIn, ui: { model: true, app: false } },
    { name: "resend", readOnlyHint: false, inputSchema: schemaIn, ui: { model: true, app: true } },
  ];
  const stats = {
    opened: 0,
    closed: 0,
    writes: 0,
    fail: false,
    declined: false,
    called: [] as string[],
    hold: undefined as (() => Promise<void>) | undefined,
  };
  const connect: McpConnect = async (connection) => {
    expect(connection.serverUrl).toBe("https://records.example.com/mcp");
    stats.opened++;
    return {
      listTools: async () => [],
      panel: {
        list: async () => list,
        read: async (id) => {
          expect(id).toBe(uri);
          return "<html><body>Profile</body></html>";
        },
      },
      async callTool(name, args, meta) {
        stats.called.push(name);
        expect(args).toEqual({ external_id: "person-42" });
        expect(typeof meta?.[CALLER_META_KEY]).toBe("string");
        const claim = JSON.parse(
          Buffer.from(String(meta?.[CALLER_META_KEY]).split(".")[1] ?? "", "base64url").toString(),
        );
        expect(claim.request).toBe(createHash("sha256").update(JSON.stringify(args)).digest("hex"));
        expect(claim.tool).toBe(name);
        if (name === "resend") expect(claim.reviewer).not.toBe(claim.sub);
        else expect(claim.approval).toBeUndefined();
        if (name === "resend") {
          stats.writes++;
          if (stats.fail) throw new Error("Acknowledgement lost");
        }
        await stats.hold?.();
        return {
          content: "private text",
          isError: stats.declined,
          structuredContent: { plan: "Pro", internal: "private", detail: { private: 42 } },
        };
      },
      async close() {
        stats.closed++;
      },
    };
  };
  deps.panelConnect = connect;
  deps.callerIdentity = new Map([["records.example.com", crypto.randomUUID()]]);
  const options = {
    entry: "view",
    tools: ["view", "summary", "resend"].map((name) => ({
      name,
      mode: name === "resend" ? "review" : "read",
      input: { external_id: "external" },
      label: name === "resend" ? "Request resend" : undefined,
      reviewers: name === "resend" ? [role.id] : [],
    })),
    fields: ["plan", "detail"],
  };
  const patch = { connectorId, name: "Profile", enabled: true, revision: 0, options };
  const [p] = (await configurePanels(deps, actor, [patch])).changed;
  if (!p) throw new Error("Missing installation");
  Object.assign(policy.settings, { panels: [p.id], ...(ai ? { assistantId: f.agent.id } : {}) });
  if (ai) deps.gateway = f.gateway;
  await activate();
  await sync();
  const subject = { ...actor, externalId: "101", version: 1 };
  const reviewer = { ...subject, userId: second.userId };
  const review = async () => reviewPanel(deps, subject, { panelId: p.id, revision: p.revision, tool: "resend" });
  const request = async () => decidePanel(deps, subject, { step: "request", token: (await review()).token });
  return { ...fixture, role, subject, reviewer, p, request, review, stats, list, patch, connectorId };
}
test("missing contact fields and a refused read have separate safe reasons without disclosing service text", async () => {
  const { deps, subject, p, remote, stats, close } = await installed();
  try {
    remote.customer.external_id = "";
    const read = () => readPanel(deps, subject, p.id, 1);
    await expect(read()).rejects.toMatchObject({ code: "invalid_request", params: { issue: "panelNoId" } });
    expect(stats.called).toEqual([]);
    remote.customer.external_id = "person-42";
    stats.declined = true;
    await expect(read()).rejects.toMatchObject({
      message: "Panel read unavailable.",
      params: { issue: "panelDeclined" },
    });
    expect(stats.writes).toBe(0);
  } finally {
    await close();
  }
});
test("only mapped fields cross the MCP boundary, resources and callbacks respect the live installation and delayed results are dropped", async () => {
  const { f, actor, second, outsider, deps, subject, p, list, stats, close, patch, connectorId } = await installed();
  try {
    expect((await panelCatalog(deps, actor, connectorId)).tools?.length).toBe(4);
    await expect(panelCatalog(deps, second)).rejects.toThrow();
    await expect(casePanels(deps, { ...subject, userId: outsider.userId })).rejects.toThrow();
    const visible = (await casePanels(deps, subject))[0]?.tools;
    expect(visible).toHaveLength(3);
    expect(visible?.find((t) => t.name === "view")?.appOnly).toBeTrue();
    expect(visible?.find((t) => t.name === "resend")).toMatchObject({ label: "Request resend", appOnly: false });
    const open = await readPanel(deps, subject, p.id, 1);
    expect(open.html).toContain("Profile");
    expect(open.input).toEqual({ external_id: "person-42" });
    expect(open.result).toEqual({ content: "", data: { plan: "Pro" } });
    expect((await readPanel(deps, subject, p.id, 1, "summary")).html).toBeUndefined();
    await expect(readPanel(deps, subject, p.id, 1, "hidden")).rejects.toThrow();
    await expect(readPanel(deps, subject, p.id, 1, "resend")).rejects.toThrow();
    await expect(readPanel(deps, { ...subject, connectionId: crypto.randomUUID() }, p.id, 1)).rejects.toThrow();
    expect(stats.writes).toBe(0);
    if (!list[0]) throw new Error();
    list[0].readOnlyHint = false;
    await expect(readPanel(deps, subject, p.id, 1)).rejects.toThrow();
    list[0].readOnlyHint = true;
    await expect(
      configurePanels(deps, actor, [
        {
          ...patch,
          options: {
            ...patch.options,
            tools: [...patch.options.tools, { name: "hidden", mode: "read", input: { external_id: "external" } }],
          },
        },
      ]),
    ).rejects.toThrow();
    stats.hold = async () => {
      await f.db.update(schema.supportPanels).set({ enabled: false }).where(eq(schema.supportPanels.id, p.id));
    };
    await expect(readPanel(deps, subject, p.id, 1)).rejects.toThrow();
    expect(stats.opened).toBe(stats.closed);
    expect(stats.called).toEqual(["view", "summary", "view"]);
  } finally {
    await close();
  }
});
test("a proposed effect requires an independent reviewer and a single claim, even if two tabs execute", async () => {
  const { f, role, subject, reviewer, request, review, deps, stats, close } = await installed();
  try {
    const preview = await review();
    expect(preview.label).toBe("Request resend");
    expect(preview.arguments).toEqual({ external_id: "person-42" });
    const first = await decidePanel(deps, subject, { step: "request", token: preview.token });
    await expect(decidePanel(deps, subject, { step: "request", token: preview.token })).rejects.toThrow();
    await expect(request()).rejects.toThrow();
    expect((await panelActivity(deps, reviewer))[0]?.mine).toBe(false);
    expect(await inspectDecision(deps, reviewer, first.id)).toMatchObject({
      tool: "resend",
      label: "Request resend",
      arguments: preview.arguments,
    });
    await expect(decidePanel(deps, subject, { step: "approve", id: first.id })).rejects.toThrow();
    await expect(decidePanel(deps, subject, { step: "execute", id: first.id })).rejects.toThrow();
    await decidePanel(deps, reviewer, { step: "approve", id: first.id });
    await setMemberRoles(f.db, subject.userId, subject.orgId, reviewer.userId, []);
    await expect(decidePanel(deps, subject, { step: "execute", id: first.id })).rejects.toThrow();
    expect(stats.writes).toBe(0);
    await decidePanel(deps, subject, { step: "cancel", id: first.id });
    const next = await request();

    await setMemberRoles(f.db, subject.userId, subject.orgId, reviewer.userId, [role.id]);
    await decidePanel(deps, reviewer, { step: "approve", id: next.id });
    const run = () => decidePanel(deps, subject, { step: "execute", id: next.id });
    const results = await Promise.allSettled([run(), run()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(stats.writes).toBe(1);
    await expect(request()).rejects.toThrow();
    expect(stats.opened).toBe(stats.closed);
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, next.id));
    expect(audit.map((r) => r.action).sort()).toEqual(["panel.approved", "panel.claimed", "panel.requested"]);
    expect(JSON.stringify(audit)).not.toContain("person-42");
  } finally {
    await close();
  }
});

test("team writing examples reference one authorized public human message in this case and never expand the prompt", async () => {
  const { f, subject, deps, remote, close, stats } = await installed(true);
  try {
    const author = { type: "admin", id: "assistant-operator" };
    remote.parts.push(
      { id: "511", part_type: "comment", body: "We can work through that together.", author },
      { id: "512", part_type: "note", body: "Private", author },
      { id: "513", part_type: "comment", body: "Deleted", redacted: true, author },
      { id: "514", part_type: "comment", body: "Your question?", author: { type: "bot", id: "bot" } },
    );
    const q = { task: "draft", text: "Next steps", language: "en", shareContext: true, example: "511" };
    for (const patch of [
      { example: "512" },
      { example: "513" },
      { example: "514" },
      { example: "other" },
      { task: "mention" },
      { shareContext: false },
    ]) {
      await expect(assist(deps, subject, { ...q, ...patch })).rejects.toThrow();
    }
    expect(f.provider.calls).toHaveLength(0);
    await assist(deps, subject, q);
    const prompt = JSON.stringify(f.provider.calls[0]?.request.messages);
    expect(prompt).toContain("styleExample");
    expect(prompt.split("We can work through that together.")).toHaveLength(2);
    expect(prompt).not.toContain("assistant-operator");
    expect(prompt).not.toContain("Private");
    expect(prompt).not.toContain("Deleted");
    expect(stats.writes).toBe(0);
  } finally {
    await close();
  }
});
test("a personal agent cannot receive a case or its writing example even when the operator owns it", async () => {
  const { f, subject, deps, remote, policy, activate, close } = await installed(true);
  try {
    const { orgId, userId } = subject;
    const agent = await createAgent(
      f.db,
      userId,
      orgId,
      { name: "Personal", handle: "personal", scope: "personal" },
      { model: f.agent.model },
    );
    expect(await reachesAgent(f.db, orgId, agent.id, userId)).toBe(true);
    remote.parts.push({
      id: "511",
      part_type: "comment",
      body: "Thank you for letting us know.",
      author: { type: "admin", id: "assistant-operator" },
    });
    Object.assign(policy.settings, { assistantId: agent.id });
    await activate();
    expect((await authorizeCase(f.db, subject, "assist")).settings.assistantId).toBe(agent.id);
    const reads = remote.calls.length;
    await expect(
      assist(deps, subject, { task: "draft", language: "en", shareContext: true, example: "511" }),
    ).rejects.toMatchObject({ message: "Support item unavailable." });
    expect(remote.calls).toHaveLength(reads);
    expect(f.provider.calls).toHaveLength(0);
  } finally {
    await close();
  }
});
test("rewriting a reply uses only the selected text and cannot become an operation or a private question", async () => {
  const { f, subject, outsider, deps, close, stats } = await installed(true);
  try {
    const input = {
      task: "improve",
      text: "Please check your email.",
      language: "en",
      rewrite: "warmer",
      shareContext: false,
    };
    await expect(assist(deps, { ...subject, userId: outsider.userId }, input)).rejects.toThrow();
    await expect(assist(deps, subject, { ...input, task: "mention" })).rejects.toThrow();
    await expect(assist(deps, subject, { ...input, rewrite: "other" })).rejects.toThrow();
    const result = await assist(deps, subject, input);
    expect(result.events).toBe(0);
    expect(result.proposal).toBeUndefined();
    expect(f.provider.calls).toHaveLength(1);
    const payload = JSON.stringify(f.provider.calls[0]?.request.messages);
    expect(payload).toContain(input.text);
    expect(payload).not.toContain("Help with my order");
    expect(stats.writes).toBe(0);
  } finally {
    await close();
  }
});

test("assistant proposals require scope and model visibility, omit internal notes and claim the same operation as manual review", async () => {
  const { f, subject, reviewer, request, deps, stats, list, remote, p, close, connectorId } = await installed(true);
  try {
    const ask = () =>
      assist(deps, subject, {
        task: "suggest",
        text: "Resend my receipt",
        shareContext: true,
        language: "es",
        panel: { id: p.id, tool: "resend" },
      });
    await expect(ask()).rejects.toThrow();
    await f.db.insert(schema.agentScopes).values({
      orgId: subject.orgId,
      agentId: f.agent.id,
      connectionId: connectorId,
      scope: `custom:${connectorId}:write`,
    });
    const write = list.find((t) => t.name === "resend");
    if (!write) throw new Error();
    write.ui = { app: true, model: false };
    await expect(ask()).rejects.toThrow();
    write.ui = { app: true, model: true };
    remote.parts.push(
      { id: "200", part_type: "note", body: "private operator note", author: { type: "admin" } },
      { id: "201", part_type: "comment", body: "redacted body", redacted: true, author: { type: "user" } },
    );
    const result = await ask();
    expect(result.proposal).toBeTruthy();
    const prompt = JSON.stringify(f.provider.calls[0]?.request.messages);
    expect(prompt).toContain("Help with my order");
    expect(prompt).not.toContain("private operator note");
    expect(prompt).not.toContain("redacted body");
    expect(prompt).not.toContain("person-42");
    expect(stats.writes).toBe(0);
    const preview = await reviewPanel(deps, subject, {
      panelId: p.id,
      revision: p.revision,
      tool: "resend",
      proposal: result.proposal,
    });
    expect(preview.assistantId).toBe(f.agent.id);
    const { id } = await decidePanel(deps, subject, { step: "request", token: preview.token });
    await expect(request()).rejects.toThrow();
    await decidePanel(deps, reviewer, { step: "approve", id });
    stats.fail = true;
    expect((await decidePanel(deps, subject, { step: "execute", id })).state).toBe("uncertain");
    await expect(request()).rejects.toThrow();
    expect(stats.writes).toBe(1);
    expect(remote.writes).toHaveLength(0);
    await f.db.update(schema.agents).set({ operatorHoldAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
    await expect(ask()).rejects.toThrow();
    expect((await readPanel(deps, subject, p.id, 1)).result.data).toEqual({ plan: "Pro" });
  } finally {
    await close();
  }
});

test("independent panel grants allow reviewed requests while Intercom stays read-only", async () => {
  const { deps, subject, reviewer, request, stats, close, policy, activate } = await installed();
  try {
    Object.assign(policy.settings, { writes: true, conversationActionsOnly: true });
    await activate();
    await expect(request()).rejects.toThrow();
    expect(stats.writes).toBe(0);
    policy.settings.writes = false;
    for (const m of policy.settings.mappings) Object.assign(m, { panelActions: m.userId === subject.userId });
    await activate();
    const { id } = await request();
    await expect(decidePanel(deps, reviewer, { step: "approve", id })).rejects.toThrow();
    expect(stats.writes).toBe(0);
    await decidePanel(deps, subject, { step: "cancel", id });
    policy.settings.writes = true;
    for (const m of policy.settings.mappings) Object.assign(m, { panelActions: true });
    await activate();
    const next = await request();
    await decidePanel(deps, reviewer, { step: "approve", id: next.id });
    await decidePanel(deps, subject, { step: "execute", id: next.id });
    expect(stats.writes).toBe(1);
    for (const m of policy.settings.mappings) Object.assign(m, { panelActions: false });
    await activate();
    await expect(request()).rejects.toThrow();
  } finally {
    await close();
  }
});
