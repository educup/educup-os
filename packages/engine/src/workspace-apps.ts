import { and, type Database, eq, isNull, or, schema } from "@agenteschat/db";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { assertActiveMembership, can, getMembership } from "./organizations";

const apps = schema.workspaceApps;
type Link = Pick<typeof apps.$inferInsert, "name" | "category" | "url" | "audience">;
async function access(db: Database, userId: string, orgId: string) {
  const membership = await getMembership(db, userId, orgId, { fresh: true });
  if (!membership) throw new ForbiddenError();
  assertActiveMembership(membership);
  return can(membership, "manage_connectors");
}

export async function workspaceCatalog(db: Database, userId: string, orgId: string, appId?: string) {
  const manage = await access(db, userId, orgId);
  const items = await db
    .select({
      id: apps.id,
      name: apps.name,
      category: apps.category,
      url: apps.url,
      audience: apps.audience,
      ownerId: apps.ownerId,
    })
    .from(apps)
    .where(
      and(
        eq(apps.orgId, orgId),
        isNull(apps.archivedAt),
        appId ? eq(apps.id, appId) : undefined,
        or(eq(apps.audience, "workspace"), eq(apps.ownerId, userId)),
      ),
    )
    .orderBy(apps.name, apps.id);
  if (appId && !items.length) throw new NotFoundError();
  return { manage, items };
}

export async function linkWorkspaceApp(db: Database, userId: string, orgId: string, input: Link) {
  return db.transaction(async (tx) => {
    if (!(await access(tx, userId, orgId))) throw new ForbiddenError();
    const url = URL.parse(input.url);
    if (url?.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      throw new ValidationError("Expected an HTTPS link without credentials, query or fragment");
    const [app] = await tx
      .insert(apps)
      .values({
        orgId,
        ownerId: userId,
        name: input.name,
        category: input.category,
        audience: input.audience,
        url: url.href,
      })
      .returning({ id: apps.id });
    if (!app) throw new Error("Missing app");
    await tx.insert(schema.workspaceAppEvents).values({ orgId, appId: app.id, actorId: userId, action: "linked" });
    return app;
  });
}

export async function archiveWorkspaceApp(db: Database, userId: string, orgId: string, appId: string) {
  await db.transaction(async (tx) => {
    if (!(await access(tx, userId, orgId))) throw new ForbiddenError();
    const [app] = await tx
      .update(apps)
      .set({ archivedAt: new Date() })
      .where(
        and(
          eq(apps.orgId, orgId),
          eq(apps.id, appId),
          isNull(apps.archivedAt),
          or(eq(apps.audience, "workspace"), eq(apps.ownerId, userId)),
        ),
      )
      .returning({ id: apps.id });
    if (!app) throw new NotFoundError();
    await tx.insert(schema.workspaceAppEvents).values({ orgId, appId, actorId: userId, action: "archived" });
  });
}
