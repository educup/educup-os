import { expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  archiveWorkspaceApp,
  createOrganization,
  ForbiddenError,
  linkWorkspaceApp,
  NotFoundError,
  sameInstallation,
  ValidationError,
  workspaceCatalog,
} from "../src";
import { addMember, setup } from "./fixtures";

test("installation identity changes on every binding dimension", () => {
  const binding = {
    version: 1,
    orgId: "a",
    installationId: "installed",
    connectionId: "linked",
    resource: "inventory",
    audience: "staff",
    revision: "1",
  } as const;
  expect(sameInstallation(binding, { ...binding })).toBe(true);
  for (const key of Object.keys(binding)) expect(sameInstallation(binding, { ...binding, [key]: "other" })).toBe(false);
});

test("catalog rechecks membership and hides private, foreign and archived apps", async () => {
  const f = await setup();
  try {
    const { db, owner, org } = f;
    const member = await addMember(db, org.id, "member");
    const { organization: other } = await createOrganization(db, owner.id, { name: "Other", context: "Synthetic" });
    const input = { name: "Hours", category: "Time", audience: "workspace", url: "https://example.com/hours" } as const;
    const link = (url: string) => linkWorkspaceApp(db, owner.id, org.id, { ...input, url });
    for (const url of ["javascript:void(0)", "https://user@example.com", "https://example.com/?key=1"])
      await expect(link(url)).rejects.toBeInstanceOf(ValidationError);
    await expect(linkWorkspaceApp(db, member.id, org.id, input)).rejects.toBeInstanceOf(ForbiddenError);
    const shared = await link(input.url);
    const personal = await linkWorkspaceApp(db, owner.id, org.id, { ...input, audience: "personal" });
    expect((await workspaceCatalog(db, member.id, org.id)).items.map((a) => a.id)).toEqual([shared.id]);
    await expect(workspaceCatalog(db, member.id, org.id, personal.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(workspaceCatalog(db, owner.id, other.id, shared.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveWorkspaceApp(db, member.id, org.id, shared.id)).rejects.toBeInstanceOf(ForbiddenError);
    const m = schema.organizationMembers;
    await db.delete(m).where(and(eq(m.orgId, org.id), eq(m.userId, member.id)));
    await expect(workspaceCatalog(db, member.id, org.id, shared.id)).rejects.toBeInstanceOf(ForbiddenError);
    await archiveWorkspaceApp(db, owner.id, org.id, shared.id);
    await expect(workspaceCatalog(db, owner.id, org.id, shared.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveWorkspaceApp(db, owner.id, org.id, shared.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.select().from(schema.workspaceAppEvents)).toHaveLength(3);
  } finally {
    await f.close();
  }
});
