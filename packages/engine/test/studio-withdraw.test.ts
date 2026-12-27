import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { releaseQueue, requestPublication } from "../src/studio/activation";
import { catalog, unpublish } from "../src/studio/catalog";
import { exchangeLaunch, launch, runtimeActor } from "../src/studio/runtime";
import { projectFixture } from "./studio-fixture";

test("withdrawal binds to the active release, revokes launches, preserves history and prevents replay", async () => {
  const f = await projectFixture();
  try {
    const { appId, admin, db, editor, orgId } = f;
    const v = await f.accept(await f.open());
    const releaseId = await f.publish(v);
    const origin = "https://team.example.org",
      env = { publicUrl: origin };
    const pass = () => launch(db, admin, env, { appId, releaseId, origin, embedded: true });
    const redeem = (code: string) =>
      exchangeLaunch(db, env, origin, { appId, orgId, code, environment: "production" }, admin);
    const handle = await redeem((await pass()).code);
    const open = (await pass()).code;
    const current = () => runtimeActor(db, env, { orgId, appId }, handle.token, origin, admin);
    expect((await current()).userId).toBe(admin.userId);
    const other = await requestPublication(db, admin, { appId, version: v, expected: releaseId, key: randomUUID() });
    await expect(unpublish(db, editor, appId, releaseId)).rejects.toThrow();
    await expect(unpublish(db, admin, appId, randomUUID())).rejects.toThrow();
    expect((await current()).userId).toBe(admin.userId);
    await unpublish(db, admin, appId, releaseId);
    await expect(current()).rejects.toThrow();
    await expect(redeem(open)).rejects.toThrow();
    await expect(pass()).rejects.toThrow();
    const log = await releaseQueue(db, admin, appId);
    expect(log.active).toBeNull();
    expect(log.releases[0]?.id).toBe(releaseId);
    expect(log.jobs.find((j) => j.jobId === other.jobId)?.state).toBe("cancelled");
    expect((await catalog(db, admin, { appId })).items.length).toBe(1);
    expect((await catalog(db, admin, { appId: randomUUID() })).items).toHaveLength(0);
    const newRelease = await f.publish(v);
    expect(newRelease).not.toBe(releaseId);
    await expect(unpublish(db, admin, appId, releaseId)).rejects.toThrow();
    await expect(current()).rejects.toThrow();
  } finally {
    await f.close();
  }
}, 30000);
