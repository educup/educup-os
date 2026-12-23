import { afterEach, expect, test } from "bun:test";
import { countQueries, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  createAgent,
  createArtifact,
  createChannel,
  createRole,
  ForbiddenError,
  getArtifact,
  insertMessage,
  NotFoundError,
  setFileSharing,
  setMemberRoles,
  updateArtifact,
} from "../src";
import { getArtifactsBatch } from "../src/artifacts";
import { absorb } from "../src/personal-agents/provenance";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const person = (userId: string) => ({ type: "person" as const, userId });
const table = (cell: string) => ({ kind: "table" as const, columns: ["A"], rows: [[cell]] });

/** A run of Bia's that reached something private and kept only her: what it writes is held to her. */
async function heldRun(ownerId: string) {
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

/** `getArtifact` for each ref, a refusal as null: what the page's one read has to answer, file by file. */
const oneByOne = async (userId: string, refs: { id: string; version?: number }[]) => {
  const read = await Promise.all(
    refs.map((r) =>
      getArtifact(f.artifactDeps, person(userId), f.org.id, r.id, r.version).catch((e) => {
        if (e instanceof NotFoundError || e instanceof ForbiddenError) return null;
        throw e;
      }),
    ),
  );
  return read.filter((a) => a !== null);
};

test("a page's files read at once are what each read alone gives each person", async () => {
  f = await setup({});
  const [bia, caio, duda] = await Promise.all(
    ["Bia", "Caio", "Duda"].map((n) => addMember(f.db, f.org.id, "member", n)),
  );
  if (!bia || !caio || !duda) throw new Error("no people");
  const vault = await createChannel(f.db, bia.id, f.org.id, { name: "cofre", visibility: "private" });
  const make = (title: string, channelId?: string) =>
    createArtifact(f.artifactDeps, person(bia.id), f.org.id, { title, channelId, content: table(title) });
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });

  const open = await make("open", f.general.id);
  await updateArtifact(f.artifactDeps, person(bia.id), f.org.id, open.id, { content: table("second") });
  const closed = await make("closed", vault.id);
  const forCaio = await make("for Caio", vault.id);
  await setFileSharing(f.artifactDeps, bia.id, f.org.id, forCaio.id, { mode: "people", userIds: [caio.id] });
  const finance = await createRole(f.db, f.owner.id, f.org.id, { name: "Finance", permissions: [] });
  await setMemberRoles(f.db, f.owner.id, f.org.id, duda.id, [finance.id]);
  const forFinance = await make("for Finance", vault.id);
  await setFileSharing(f.artifactDeps, bia.id, f.org.id, forFinance.id, { mode: "people", roleIds: [finance.id] });
  const drive = await make("of the Drive");
  await setFileSharing(f.artifactDeps, bia.id, f.org.id, drive.id, { mode: "conversation" });
  const gone = await make("gone", f.general.id);
  await f.db.update(schema.artifacts).set({ deletedAt: new Date() }).where(eq(schema.artifacts.id, gone.id));
  const held = await make("held", f.general.id);
  await f.db
    .update(schema.artifactVersions)
    .set({ runId: await heldRun(bia.id) })
    .where(eq(schema.artifactVersions.artifactId, held.id));
  const document = await createArtifact(f.artifactDeps, person(bia.id), f.org.id, {
    title: "document",
    channelId: f.general.id,
    content: { kind: "document", markdown: "# Plan" },
  });

  const refs = [
    { id: open.id },
    { id: open.id, version: 1 },
    { id: open.id, version: 9 },
    { id: open.id, version: 2 ** 40 },
    { id: closed.id, version: 1 },
    { id: forCaio.id },
    { id: forFinance.id },
    { id: drive.id },
    { id: gone.id },
    { id: held.id },
    { id: document.id },
    { id: crypto.randomUUID() },
  ];
  // The version past the column's range is the one thing a single read fails on.
  const single = refs.filter((r) => r.version !== 2 ** 40);
  const titles = async (userId: string) => {
    const batch = await getArtifactsBatch(f.artifactDeps, userId, f.org.id, refs);
    expect(batch).toEqual(await oneByOne(userId, single));
    return batch.map((a) => a.title);
  };
  expect(await titles(bia.id)).toEqual([
    "open",
    "open",
    "closed",
    "for Caio",
    "for Finance",
    "of the Drive",
    "held",
    "document",
  ]);
  expect(await titles(caio.id)).toEqual(["open", "open", "for Caio", "document"]);
  expect(await titles(duda.id)).toEqual(["open", "open", "for Finance", "document"]);
  // An administrator: every channel's files and the Drive's, never what a run holds to Bia.
  expect(await titles(f.owner.id)).toEqual([
    "open",
    "open",
    "closed",
    "for Caio",
    "for Finance",
    "of the Drive",
    "document",
  ]);
});

test("a page of files costs the same few statements, however many it has", async () => {
  f = await setup({});
  const made: { id: string; title: string }[] = [];
  for (let i = 0; i < 12; i++)
    made.push(
      await createArtifact(f.artifactDeps, person(f.owner.id), f.org.id, {
        title: `t${i}`,
        channelId: f.general.id,
        content: table(`${i}`),
      }),
    );
  const cost = (n: number) =>
    countQueries(() =>
      getArtifactsBatch(
        f.artifactDeps,
        f.owner.id,
        f.org.id,
        made.slice(0, n).map((a) => ({ id: a.id, version: 1 })),
      ),
    );
  const one = await cost(1);
  const all = await cost(12);
  expect(all.result.map((a) => a.title)).toEqual(made.map((a) => a.title));
  expect(all.queries).toBe(one.queries);
});
