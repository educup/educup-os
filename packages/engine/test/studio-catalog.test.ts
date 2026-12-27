import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  ConflictError,
  createOrganization,
  ForbiddenError,
  linkWorkspaceApp,
  NotFoundError,
  ValidationError,
} from "../src";
import { access, apps, scoped } from "../src/studio/access";
import {
  archiveProject,
  catalog,
  context,
  createProject,
  pendingTransfers,
  prefer,
  proposal,
  savePolicy,
  transferApp,
  updateSettings,
} from "../src/studio/catalog";
import { inspectRepository, prepare } from "../src/studio/manifest";
import { install, registry } from "../src/studio/registry";
import { applyEdits, checkTree, combine, readFile, safeFile, search, tree } from "../src/studio/source";
import { starter, templates } from "../src/studio/starters";
import { addMember, setup } from "./fixtures";

test("templates export plain source, inert metadata and a lock. Component upgrades never discard edits", async () => {
  for (const kind of templates) {
    const files = starter("<Research>", "<script>alert(1)</script>", kind);
    expect(inspectRepository(files).warnings).toEqual([]);
    expect(files["web/index.html"]).toContain("&lt;Research&gt;");
    const built = await prepare(files);
    expect(built.manifest.name).toBe("<Research>");
    expect(Object.keys(JSON.parse(built.artifact)).sort()).toEqual(
      kind === "portal" ? ["app.js", "base.css", "index.html", "internal.html"] : ["app.js", "base.css", "index.html"],
    );
    expect(built.operations.length).toBe(kind === "leave" ? 4 : 0);
  }
  const item = registry().items.find((i) => i.name === "data-grid");
  expect(item?.files.at(0)?.target).toBe("components/data-grid.html");
  const base = starter("Requests", "Team", "blank");
  const first = install(base, ["data-grid"]);
  const path = "components/data-grid.html";
  expect(first.changed).toContain(path);
  const edited = { ...first.files, [path]: "customized" };
  expect(install(edited, ["data-grid"], false).conflicts).toEqual([path]);
  expect(() => install(edited, ["data-grid"])).toThrow(ConflictError);
  expect(edited[path]).toBe("customized");
  expect(install(first.files, ["data-grid"]).changed).toEqual([]);
});

test("file reads, granular edits and merging stay bounded in a large project", () => {
  const files = Object.fromEntries(
    Array.from({ length: 3200 }, (_, i) => [`web/page-${String(i).padStart(4, "0")}.html`, "Line 1\nTitle example"]),
  );
  expect(checkTree(files).count).toBe(3200);
  expect(tree(files, "page", 3000).next).toBe(3100);
  expect(tree(files, "page", 3100).next).toBeNull();
  expect(search(files, "Title", "web/", 80).matches.at(0)).toMatchObject({
    path: "web/page-0080.html",
    line: 2,
    column: 1,
  });
  const path = "web/page-0160.html";
  const other = "web/page-0790.html";
  const initial = readFile(files, path);
  expect(readFile(files, path, 3, 4).content).toBe("e 1\n");
  const one = applyEdits(files, [{ path, previous: initial.hash, content: "A" }]);
  const two = applyEdits(files, [{ path: other, content: null }]);
  expect(combine(files, two, one).files[path]).toBe("A");
  expect(Object.hasOwn(combine(files, one, two).files, other)).toBe(false);
  expect(combine(files, one, { ...files, [path]: "B" }).conflicts).toEqual([path]);
  expect(() => applyEdits(one, [{ path, previous: initial.hash, content: "old" }])).toThrow(ConflictError);
  for (const bad of [
    "/home",
    "a//b",
    "foo/../src",
    ".env",
    ".env.local",
    "test/.git/config",
    "web/.ssh/key",
    "C:\\os",
    "a/CON",
    "__proto__",
    "a\u0001b",
  ])
    expect(safeFile(bad)).toBe(false);
  expect(() => checkTree({ File: "x", file: "y" })).toThrow(ValidationError);
  expect(() => checkTree({ a: "x", "a/sub": "y" })).toThrow(ValidationError);
  expect(() => checkTree({ "file.ts": "a".repeat(530000) })).toThrow(ValidationError);
});

test("catalog filters links and projects, checks workspace and source grants, and revalidates stale pins", async () => {
  const f = await setup();
  try {
    const { db, org, owner } = f;
    const person = await addMember(db, org.id, "member");
    const { organization: other } = await createOrganization(db, owner.id, { name: "Another", context: "Synthetic" });
    const admin = { orgId: org.id, userId: owner.id };
    const member = { orgId: org.id, userId: person.id };
    const input = {
      appId: randomUUID(),
      name: "Team reports",
      category: "Numbers",
      description: "Monthly",
      backend: "static",
      template: "dashboard",
      audience: "workspace",
    } as const;
    const { appId } = input;
    expect((await proposal(db, admin, input)).warnings).toContain("github_setup");
    await expect(createProject(db, member, input)).rejects.toBeInstanceOf(ForbiddenError);
    const a = await createProject(db, admin, input);
    expect(await createProject(db, admin, input)).toEqual(a);
    await expect(createProject(db, admin, { ...input, name: "Different" })).rejects.toBeInstanceOf(ConflictError);
    expect((await context(db, member, appId)).rights).toEqual(["run"]);
    expect(await context(db, member, appId)).not.toHaveProperty("head");
    expect(await context(db, member, appId)).not.toHaveProperty("source");
    await expect(context(db, { ...admin, orgId: other.id }, appId)).rejects.toBeInstanceOf(NotFoundError);
    const link = await linkWorkspaceApp(db, owner.id, org.id, {
      name: "Office",
      url: "https://example.com",
      category: "Information",
      audience: "workspace",
    });
    await prefer(db, member, link.id, { favorite: true });
    expect((await catalog(db, member, { filter: "favorites" })).items.map((x) => x.appId)).toEqual([link.id]);
    await prefer(db, member, appId, { pinned: true, opened: true });
    expect((await catalog(db, member, { query: "nUmBeR", filter: "recent" })).total).toBe(1);
    const settings = {
      appId,
      name: input.name,
      description: "",
      category: input.category,
      expected: 1,
      grants: [{ kind: "user" as const, id: member.userId, rights: ["edit" as const] }],
      audience: "grants" as const,
      review: true,
      automatic: false,
      budgetCents: 0,
    };
    await expect(updateSettings(db, member, settings)).rejects.toBeInstanceOf(ForbiddenError);
    await updateSettings(db, admin, settings);
    expect((await context(db, member, appId)).rights.sort()).toEqual(["edit", "source"]);
    await expect(prefer(db, member, appId, { opened: true })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateSettings(db, admin, settings)).rejects.toBeInstanceOf(ConflictError);
    await updateSettings(db, admin, { ...settings, expected: 2, grants: [] });
    expect((await catalog(db, member, { filter: "pinned" })).items).toEqual([]);
    await expect(access(db, member, appId)).rejects.toBeInstanceOf(NotFoundError);
    await archiveProject(db, admin, appId, 3);
    await expect(context(db, admin, appId)).rejects.toBeInstanceOf(NotFoundError);
    expect(
      (
        await db
          .select()
          .from(apps)
          .where(scoped(apps, { orgId: org.id, appId }))
      )[0]?.archivedAt,
    ).toBeTruthy();
  } finally {
    await f.close();
  }
});

test("an administrator opts members into creation. A personal transfer requires review and respects the quota", async () => {
  const f = await setup();
  try {
    const { db, org, owner } = f;
    const orgId = org.id;
    const user = await addMember(db, orgId, "member");
    const member = { orgId, userId: user.id },
      admin = { orgId, userId: owner.id };
    const p = {
      expected: 0,
      membersCreate: true,
      appLimit: 1,
      budgetCents: 0,
      review: true,
      automatic: false,
      installationId: null,
      repositoryOwner: null,
      region: "auto",
    };
    await expect(savePolicy(db, member, p)).rejects.toBeInstanceOf(ForbiddenError);
    await savePolicy(db, admin, p);
    await expect(savePolicy(db, admin, p)).rejects.toBeInstanceOf(ConflictError);
    const input = {
      appId: randomUUID(),
      name: "Private",
      description: "",
      category: "Work",
      template: "utility",
      audience: "personal",
      backend: "static",
    } as const;
    const { appId } = input;
    await createProject(db, member, input);
    await expect(createProject(db, admin, { ...input, appId: randomUUID() })).rejects.toBeInstanceOf(ConflictError);
    expect((await catalog(db, admin)).total).toBe(0);
    const propose = { appId, action: "propose" as const, ownerId: owner.id, expected: 1 };
    await transferApp(db, member, propose);
    expect(await pendingTransfers(db, admin)).toHaveLength(1);
    await expect(transferApp(db, member, { ...propose, action: "accept", expected: 2 })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await transferApp(db, admin, { ...propose, action: "accept", expected: 2 });
    expect((await context(db, member, appId)).rights).toEqual(["run"]);
    expect((await context(db, admin, appId)).ownerId).toBe(owner.id);
    expect(await pendingTransfers(db, admin)).toEqual([]);
  } finally {
    await f.close();
  }
});
test("portable React projects pin shadcn and Tailwind, use a prepared offline install and require a remote check", async () => {
  for (const kind of templates) {
    const files = starter("Example </script>", "Test", kind, "vite");
    const report = inspectRepository(files);
    expect(report.stack).toBe("vite");
    expect(report.warnings).toEqual([]);
    expect(files["index.html"]).not.toContain("Example </script>");
    expect(files["components.json"]).toContain("https://ui.shadcn.com/schema.json");
    expect(files["src/components/ui/button.tsx"]).toContain("class-variance-authority");
    expect(files["bun.lock"]).toContain("tailwindcss");
    const manifest = JSON.parse(files["app.yaml"] ?? "{}");
    expect(manifest.commands.install).toContain("--offline");
    expect(manifest.commands.install).toContain("--frozen-lockfile");
    await expect(prepare(files)).rejects.toThrow("remote build");
  }
});
