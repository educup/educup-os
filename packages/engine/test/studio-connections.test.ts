import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { schema } from "@agenteschat/db";
import { createCalendarEvent, createChannel, drainOutbox, joinChannel, postPersonMessage, studio } from "../src";
import { ConflictError, ForbiddenError } from "../src/errors";
import { starter } from "../src/studio/starters";
import { projectFixture } from "./studio-fixture";

const env = { publicUrl: "https://os.example.org" };
const connections = [
  "calendar.read",
  "chat.search",
  "wiki.search",
  "tasks.search",
  "drive.search",
  "connectors.list",
  "model.summarize",
] as const;
async function sample() {
  const f = await projectFixture();
  try {
    const { db, appId, orgId, admin } = f;
    const manifest = JSON.parse(String(starter("Events", "Events", "website")["app.yaml"]));
    manifest.connections = connections;
    const releaseId = await f.publish(
      await f.accept(await f.edit(await f.open(), "app.yaml", JSON.stringify(manifest))),
    );
    const sessionFor = async (user: typeof admin) => {
      const { code } = await studio.launch(db, user, env, { appId, releaseId, origin: env.publicUrl, embedded: true });
      const { token } = await studio.exchangeLaunch(
        db,
        env,
        env.publicUrl,
        { orgId, appId, environment: "production", code },
        user,
      );
      const session = await studio.runtimeActor(db, env, { orgId, appId }, token, env.publicUrl, user);
      return { session, token };
    };
    return { ...f, sessionFor, releaseId };
  } catch (error) {
    await f.close();
    throw error;
  }
}
test("a selection is made outside the app, uses current visibility, never returns the full preview and stops on revocation", async () => {
  const f = await sample();
  try {
    const { db, admin, editor, viewer, appId, orgId, releaseId } = f;
    await joinChannel(db, viewer.userId, orgId, f.general.id);
    const secret = await createChannel(db, admin.userId, orgId, { name: "private-ops", visibility: "private" });
    const write = (channel: string, body: string) =>
      postPersonMessage({ db, pubsub: f.pubsub }, admin.userId, orgId, channel, { body });
    await write(secret.id, "Roadmap private");
    await write(f.general.id, "Roadmap public");
    await write(f.general.id, "Roadmap team");
    await drainOutbox(db, f.handlers);
    const { token, session } = await f.sessionFor(viewer);
    const use = (data: Record<string, unknown>) =>
      studio.workspaceAction(
        db,
        viewer,
        session,
        studio.noProviders,
        { search: f.search },
        studio.workspaceRequest.parse({ appId, token, ...data }),
      );
    const query = { request: { action: "chat.search", query: "Roadmap" } };
    await expect(use(query)).rejects.toBeInstanceOf(ForbiddenError);
    const permission = { appId, expected: 0, releaseId, allowed: [...connections] };
    await expect(studio.changeConnections(db, editor, permission)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await studio.changeConnections(db, admin, permission)).toMatchObject({ revision: 1 });
    expect(await studio.connectionSettings(db, admin, appId)).toMatchObject({ declared: [...connections] });
    const preview = await use(query);
    if (!("approval" in preview) || !preview.approval || !preview.items[0]) throw Error("No matches");
    expect(preview.items).toHaveLength(2);
    expect(JSON.stringify(preview)).not.toContain("private");
    const decision = { ...query, approval: preview.approval, selection: [preview.items[0].selection] };
    await expect(use({ ...decision, request: { ...query.request, query: "Other" } })).rejects.toBeInstanceOf(
      ConflictError,
    );
    const shared = await use(decision);
    if (!("items" in shared)) throw Error("Expected a selected result");
    expect(shared.items).toHaveLength(1);
    expect(shared.items[0]).not.toHaveProperty("selection");
    const start = "2026-10-20T13:00:00Z",
      end = "2026-10-20T14:00:00Z";
    for (const [title, include] of [
      ["Authorized", true],
      ["Unrelated", false],
    ] as const) {
      await createCalendarEvent({ db }, admin.userId, orgId, {
        title,
        start,
        end,
        recurrence: "none",
        participants: include ? [{ type: "person", id: viewer.userId }] : [],
      });
    }
    const calendar = await use({
      request: { action: "calendar.read", from: "2026-10-19T00:00:00Z", to: "2026-10-21T00:00:00Z" },
    });
    expect(JSON.stringify(calendar)).toContain("Authorized");
    expect(JSON.stringify(calendar)).not.toContain("Unrelated");
    for (const name of ["wiki.search", "drive.search", "tasks.search"])
      expect(await use({ request: { action: name, query: "Roadmap" } })).toMatchObject({ review: true, items: [] });
    expect(await use({ request: { action: "connectors.list" } })).toMatchObject({ review: true, items: [] });
    await studio.changeConnections(db, admin, { ...permission, allowed: [], expected: 1 });
    await expect(use(decision)).rejects.toBeInstanceOf(ForbiddenError);
  } finally {
    await f.close();
  }
});
test("a model summary reserves both budgets, never reissues a paid call and keeps the prompt and answer out of the job log", async () => {
  const f = await sample();
  try {
    const { db, admin, appId, releaseId } = f;
    await studio.changeConnections(db, admin, { appId, expected: 0, releaseId, allowed: ["model.summarize"] });
    let { session, token } = await f.sessionFor(admin);
    let paid = 0;
    const gateway = {
      complete: async (call: { messages: unknown; orgId: string; personId: string; kind: string }) => {
        expect(call.messages).toEqual([{ role: "user", content: "Private input" }]);
        expect(call.orgId).toBe(admin.orgId);
        expect(call.personId).toBe(admin.userId);
        expect(call.kind).toBe("summary");
        paid++;
        return { text: "Private result", costNanoUsd: 1000000 };
      },
    } as unknown as NonNullable<Parameters<typeof studio.workspaceAction>[4]["gateway"]>;
    const providers = { ...studio.noProviders, keyWrappers: [f.keyWrapper], summaryModel: "claude-sonnet-5-5" };
    const request = { action: "model.summarize" as const, text: "Private input", key: randomUUID() };
    const use = (approval?: string) =>
      studio.workspaceAction(
        db,
        admin,
        session,
        providers,
        { gateway, search: f.search },
        { request, approval, appId, token },
      );
    const proposal = await use();
    if (!("approval" in proposal) || !proposal.approval) throw Error("No preview");
    await expect(use(proposal.approval)).rejects.toBeInstanceOf(ConflictError);
    expect(paid).toBe(0);
    await studio.savePolicy(db, admin, {
      expected: 0,
      appLimit: 20,
      membersCreate: true,
      budgetCents: 200,
      review: true,
      automatic: false,
      region: "auto",
      installationId: null,
      repositoryOwner: null,
    });
    await studio.updateSettings(db, admin, { ...f.settings, expected: 2, budgetCents: 200 });
    await expect(use(proposal.approval)).rejects.toBeInstanceOf(ForbiddenError);
    ({ session, token } = await f.sessionFor(admin));
    await expect(use(proposal.approval)).rejects.toBeInstanceOf(ConflictError);
    const next = await use();
    if (!("approval" in next) || !next.approval) throw Error("Missing approval");
    expect(await use(next.approval)).toMatchObject({ text: "Private result" });
    expect(await use(next.approval)).toMatchObject({ text: "Private result" });
    expect(paid).toBe(1);
    const jobs = await db.select().from(schema.studioJobs);
    expect(jobs.find((j) => j.kind === "model")).toMatchObject({ spentCents: 1, state: "ready" });
    expect(JSON.stringify(jobs)).not.toContain("Private result");
    expect(JSON.stringify(jobs)).not.toContain("Private input");
  } finally {
    await f.close();
  }
});
