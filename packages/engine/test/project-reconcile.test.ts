import { expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  projectConfirmation,
  projectHeldElsewhere,
  reconcileTitles,
  type TitleProvider,
} from "../src/project-reconcile";
import { previewProject } from "../src/project-sync";
import { setup } from "./fixtures";

for (const mode of ["once", "inbound", "two-way"] as const)
  test("project title delivery: " + mode, async () => {
    const f = await setup();
    try {
      const { db } = f;
      const ctx = {
        orgId: f.org.id,
        actorId: f.owner.id,
        provider: "sample",
        connectionId: "c",
        version: 1,
        remoteProject: "p",
      };
      const projectId = Bun.randomUUIDv7();
      await db.insert(schema.issueProjects).values({ orgId: f.org.id, id: projectId, name: "Demo" });
      const selection = { projectId, number: 4, mode, destinations: ["d"] };
      let title = "initial",
        writes = 0,
        active = true,
        offline = false;
      const provider: TitleProvider = {
        id: "sample",
        capabilities: { destination: true, webhooks: false, drafts: false, comments: false },
        authorize: async () => active,
        items: async () => {
          const row = { id: "i", fields: { destination: "d", title, itemId: "item" } };
          return { items: [row, row] };
        },
        setTitle: async (_, change) => {
          expect(change.expected).toBe(title);
          writes++;
          if (offline) throw Error("network");
          title = change.title;
        },
      };
      const apply = () => reconcileTitles(db, provider, ctx, selection);
      await expect(reconcileTitles(db, provider, ctx, { ...selection, preview: "stale" })).rejects.toThrow(
        "project.stale",
      );
      expect(await db.select().from(schema.projectIntegrations)).toHaveLength(0);
      const page = await previewProject(provider, ctx);
      const { preview, changes } = await projectConfirmation(db, ctx, selection, page);
      expect(changes).toEqual(["create"]);
      for (const modified of [
        { destinations: ["d", "another"] },
        { projectId: Bun.randomUUIDv7() },
        { mode: mode === "once" ? ("inbound" as const) : ("once" as const) },
        { mappings: { includeDrafts: true } },
        { number: 5 },
        { cursor: "next" },
      ]) {
        await expect(reconcileTitles(db, provider, ctx, { ...selection, ...modified, preview })).rejects.toThrow(
          "project.stale",
        );
      }
      for (const change of [
        { actorId: "other" },
        { orgId: Bun.randomUUIDv7() },
        { remoteProject: "other" },
        { connectionId: "other" },
        { version: 2 },
      ])
        await expect(reconcileTitles(db, provider, { ...ctx, ...change }, { ...selection, preview })).rejects.toThrow(
          "project.stale",
        );
      expect(await db.select().from(schema.projectIntegrations)).toHaveLength(0);
      expect((await reconcileTitles(db, provider, ctx, { ...selection, preview })).created).toBe(1);
      expect((await projectConfirmation(db, ctx, selection, page)).changes).toEqual([
        mode === "once" ? "skip" : "linked",
      ]);
      const task = async () => (await db.select().from(schema.issues).where(eq(schema.issues.projectId, projectId)))[0];
      const id = (await task())?.id;
      if (!id) throw Error("missing task");
      const change = async (title: string) =>
        db.update(schema.issues).set({ title, updatedAt: new Date() }).where(eq(schema.issues.id, id));
      title = "remote";
      if (mode === "once") {
        // A finished import can be confirmed again: its linked task is skipped, never duplicated or overwritten.
        expect((await db.select().from(schema.projectIntegrations))[0]?.state).toBe("completed");
        expect(await apply()).toMatchObject({ created: 0, updated: 0, skipped: 1 });
        expect((await task())?.title).toBe("initial");
        expect(await db.select().from(schema.issues).where(eq(schema.issues.projectId, projectId))).toHaveLength(1);
        return;
      }
      expect((await apply()).updated).toBe(1);
      expect((await apply()).created).toBe(0);
      expect((await task())?.title).toBe("remote");
      const linkedPreview = (await projectConfirmation(db, ctx, selection, await previewProject(provider, ctx)))
        .preview;
      await change("local");
      await expect(reconcileTitles(db, provider, ctx, { ...selection, preview: linkedPreview })).rejects.toThrow(
        "project.stale",
      );
      expect(writes).toBe(0);
      const currentPage = await previewProject(provider, ctx);
      expect((await projectConfirmation(db, ctx, selection, currentPage)).changes).toEqual([
        mode === "two-way" ? "publish" : "update",
      ]);
      expect(
        (
          await projectConfirmation(db, ctx, selection, {
            ...currentPage,
            items: [{ id: "moved", fields: { title: "moved", itemId: "item", destination: "d" } }],
          })
        ).changes,
      ).toEqual(["review"]);
      if (mode === "inbound") {
        expect((await apply()).updated).toBe(1);
        expect(writes).toBe(0);
        return;
      }
      offline = true;
      await expect(apply()).rejects.toThrow("network");
      offline = false;
      await expect(apply()).rejects.toThrow("project.pending");
      await db
        .update(schema.projectSyncEvents)
        .set({ retryAt: new Date(0) })
        .where(eq(schema.projectSyncEvents.checkpoint, "sending"));
      expect((await apply()).published).toBe(1);
      expect(title).toBe("local");
      expect(writes).toBe(2);
      await change("different");
      title = "another";
      expect((await projectConfirmation(db, ctx, selection, await previewProject(provider, ctx))).changes).toEqual([
        "conflict",
      ]);
      expect((await apply()).conflicts).toBe(1);
      expect((await task())?.title).toBe("different");
      expect(title).toBe("another");
      await db.update(schema.issues).set({ restricted: true }).where(eq(schema.issues.id, id));
      expect((await apply()).skipped).toBe(1);
      expect(writes).toBe(2);
      active = false;
      await expect(apply()).rejects.toThrow("project.denied");
    } finally {
      await f.close();
    }
  });

test("an ended connection gives its project up: set up again here, or taken by another project", async () => {
  const f = await setup();
  try {
    const { db } = f;
    const ctx = {
      orgId: f.org.id,
      actorId: f.owner.id,
      provider: "sample",
      connectionId: "c",
      version: 1,
      remoteProject: "p",
    };
    const scope = { orgId: ctx.orgId, provider: ctx.provider, connectionId: ctx.connectionId };
    const first = Bun.randomUUIDv7(),
      second = Bun.randomUUIDv7();
    await db.insert(schema.issueProjects).values([
      { orgId: f.org.id, id: first, name: "First" },
      { orgId: f.org.id, id: second, name: "Second" },
    ]);
    let title = "initial";
    const provider: TitleProvider = {
      id: "sample",
      capabilities: { destination: true, webhooks: false, drafts: false, comments: false },
      authorize: async () => true,
      items: async () => ({ items: [{ id: "i", fields: { destination: "d", title, itemId: "item" } }] }),
      setTitle: async (_, change) => {
        title = change.title;
      },
    };
    const config = async (projectId: string) =>
      (
        await db.select().from(schema.projectIntegrations).where(eq(schema.projectIntegrations.projectId, projectId))
      )[0];
    const tasks = async (projectId: string) =>
      db.select().from(schema.issues).where(eq(schema.issues.projectId, projectId));
    const run = (projectId: string, mode: "once" | "inbound" | "two-way") =>
      reconcileTitles(db, provider, ctx, { projectId, number: 4, mode, destinations: ["d"] });

    expect((await run(first, "once")).created).toBe(1);
    expect((await config(first))?.state).toBe("completed");
    expect(await projectHeldElsewhere(db, scope, "p", second)).toBe(false);

    // The same project switches its finished import to updates from GitHub: the linked task follows, once.
    title = "remote";
    expect(await run(first, "inbound")).toMatchObject({ created: 0, updated: 1 });
    expect(await config(first)).toMatchObject({ mode: "inbound", state: "active", cursor: null });
    expect((await tasks(first)).map((t) => t.title)).toEqual(["remote"]);

    // While it is live, another project is told, and nothing of its own is written.
    expect(await projectHeldElsewhere(db, scope, "p", second)).toBe(true);
    await expect(run(second, "two-way")).rejects.toThrow("project.connected_elsewhere");
    expect(await config(second)).toBeUndefined();

    // Disconnected, it gives the project up. The first project's task is never moved: it is skipped as a link to check.
    await db
      .update(schema.projectIntegrations)
      .set({ state: "disconnected" })
      .where(eq(schema.projectIntegrations.projectId, first));
    expect(await run(second, "inbound")).toMatchObject({ created: 0, updated: 0, skipped: 1 });
    expect(await config(first)).toBeUndefined();
    expect(await config(second)).toMatchObject({ mode: "inbound", state: "active" });
    expect(await tasks(second)).toHaveLength(0);
    expect((await tasks(first)).map((t) => t.title)).toEqual(["remote"]);
  } finally {
    await f.close();
  }
});
