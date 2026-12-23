import { createHash, randomBytes } from "node:crypto";
import { FCM_PUSH_TOKEN } from "@agenteschat/adapters";
import { and, eq, gt, inArray, schema } from "@agenteschat/db";
import {
  decideApproval,
  decideExternalApproval,
  getApproval,
  operationIdSchema,
  watchChatOf,
  watchExternalReviews,
} from "@agenteschat/engine";
import { z } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import { sessionOf } from "../../auth";
import {
  type AppDeps,
  type AppEnv,
  createAppRouter,
  letsReadsPass,
  readOnlyWhileDeleting,
  requireSession,
} from "./context";

const { verifications: grants, sessions, users } = schema;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("hex");
const uuid = "[a-f0-9-]{36}";
const reads = new RegExp(
  `^(watch(/chats/${uuid}/${uuid})?|organizations/${uuid}/(voice/allowed|notifications|questions/${uuid})|wear/external/${uuid}|wear/review/${uuid}/${uuid})$`,
);
const writes = new RegExp(
  `^(organizations/${uuid}/(dms|channels/${uuid}/(messages|read|voice)|notifications/${uuid}/read|questions/${uuid}/answer)|wear/(external/${uuid}|push|unlink|review/${uuid}/${uuid}))$`,
);

// Account-level verification records, never phone cookies. Each grant dies with its issuing session.
export function wearRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  const { db } = deps;
  app.post("/wear/link", requireSession(deps.auth), async (c) => {
    const session = await sessionOf(deps.auth, c.req.raw.headers);
    if (!session) return c.body(null, 401);
    const link = secret();
    await db.insert(grants).values({
      id: `link:${digest(link)}`,
      identifier: `wear:${session.user.id}`,
      value: session.session.id,
      expiresAt: new Date(Date.now() + 60000),
    });
    return c.json({ link });
  });
  app.post("/wear/revoke", requireSession(deps.auth), async (c) => {
    await db.delete(grants).where(eq(grants.identifier, `wear:${c.get("user").id}`));
    return c.json({ ok: true });
  });
  app.post("/wear/exchange", async (c) => {
    const input = z.object({ link: z.string().length(64) }).safeParse(await c.req.json());
    if (!input.success) return c.body(null, 400);
    const token = secret();
    const granted = await db.transaction(async (tx) => {
      const [row] = await tx
        .delete(grants)
        .where(and(eq(grants.id, `link:${digest(input.data.link)}`), gt(grants.expiresAt, new Date())))
        .returning();
      if (!row) return false;
      const [parent] = await tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.id, row.value), gt(sessions.expiresAt, new Date())));
      if (!parent || row.identifier !== `wear:${parent.userId}`) return false;
      await tx.insert(grants).values({
        id: `wear:${digest(token)}`,
        identifier: row.identifier,
        value: row.value,
        expiresAt: new Date(Math.min(parent.expiresAt.getTime(), Date.now() + 30 * 86400000)),
      });
      return true;
    });
    return granted ? c.json({ token }) : c.body(null, 401);
  });
  // A watch's grant opens the few reads below and refuses any other, a workspace's boot among them.
  const watchGrant = createMiddleware<AppEnv>(async (c, next) => {
    const token = c.req.header("X-Wear-Grant");
    if (!token) return next();
    const path = c.req.path.slice("/api/app/".length);
    if (
      c.req.header("cookie") ||
      !(c.req.method === "GET" ? reads : c.req.method === "POST" ? writes : null)?.test(path)
    )
      return c.body(null, 403);
    const [user] = await db
      .select({ id: users.id, email: users.email, name: users.name, image: users.image })
      .from(grants)
      .innerJoin(sessions, eq(grants.value, sessions.id))
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(
        and(
          eq(grants.id, `wear:${digest(token)}`),
          gt(grants.expiresAt, new Date()),
          gt(sessions.expiresAt, new Date()),
        ),
      );
    if (!user) return c.body(null, 401);
    c.set("user", user);
    await next();
  });
  app.use("*", letsReadsPass(watchGrant));
  app.post("/wear/push", requireSession(deps.auth), async (c) => {
    const input = z.object({ token: z.string().regex(FCM_PUSH_TOKEN) }).safeParse(await c.req.json());
    const grant = c.req.header("X-Wear-Grant");
    if (!input.success || !grant) return c.body(null, 400);
    const id = `fcm:wear:${digest(grant)}`;
    const identifier = `wear:${c.get("user").id}`;
    const expiresAt = new Date(Date.now() + 30 * 86400000);
    await db
      .insert(grants)
      .values({ id, identifier, value: input.data.token, expiresAt })
      .onConflictDoUpdate({ target: grants.id, set: { value: input.data.token, expiresAt } });
    return c.json({ ok: true });
  });
  app.post("/wear/unlink", requireSession(deps.auth), async (c) => {
    const id = `wear:${digest(c.req.header("X-Wear-Grant") ?? "")}`;
    await db.delete(grants).where(inArray(grants.id, [id, `fcm:${id}`]));
    return c.json({ ok: true });
  });
  app.on(
    ["GET", "POST"],
    "/wear/external/:orgId",
    requireSession(deps.auth),
    readOnlyWhileDeleting(deps),
    async (c) => {
      const orgId = c.req.param("orgId");
      if (!z.uuid().safeParse(orgId).success) return c.body(null, 400);
      const userId = c.get("user").id;
      if (c.req.method === "GET") return c.json({ items: await watchExternalReviews(db, orgId, userId) });
      const body = z
        .object({
          id: z.uuid(),
          channelId: z.uuid(),
          operation: operationIdSchema,
          decision: z.enum(["approve", "refuse"]),
          revision: z.string().length(64),
        })
        .safeParse(await c.req.json());
      if (!body.success) return c.body(null, 400);
      const { id, channelId, operation, decision, revision } = body.data;
      await watchChatOf(db, userId, orgId, channelId);
      return c.json(
        await decideExternalApproval(
          { db, pubsub: deps.adapters.pubsub },
          {
            orgId,
            userId,
            channelId,
            messageId: id,
            operation_id: operation,
            decision: decision === "approve" ? "approve" : "reject",
            revision,
          },
        ),
      );
    },
  );
  app.on(
    ["GET", "POST"],
    "/wear/review/:orgId/:id",
    requireSession(deps.auth),
    readOnlyWhileDeleting(deps),
    async (c) => {
      const actor = c.get("user").id;
      const { orgId: org, id } = c.req.param();
      if (!z.uuid().safeParse(org).success || !z.uuid().safeParse(id).success) return c.body(null, 400);
      const table = schema.approvals;
      const [original] = await db
        .select()
        .from(table)
        .where(and(eq(table.orgId, org), eq(table.id, id)));
      const view = await getApproval(db, actor, org, id);
      if (!original || !view.canDecide) return c.body(null, 409);
      const a = original;
      if (a.status !== "pending" || a.expiresAt.getTime() <= Date.now()) return c.body(null, 409);
      await watchChatOf(db, actor, org, a.channelId);
      // Only compact, fully visible operations. Other tools can require extra context or verification.
      const content = JSON.stringify(a.params);
      if (
        !/^github(_\d+)?_merge_pull_request$/.test(a.tool) ||
        content.length > 600 ||
        Object.keys(a.params).some((key) => !["owner", "repo", "pull_number"].includes(key)) ||
        typeof a.params.owner !== "string" ||
        !/^[a-z0-9-]+$/i.test(a.params.owner) ||
        typeof a.params.repo !== "string" ||
        !/^[a-z0-9_.-]+$/i.test(a.params.repo) ||
        !Number.isSafeInteger(a.params.pull_number) ||
        /token|secret|password|credential/i.test(content)
      )
        return c.body(null, 422);
      const expected = JSON.stringify(original);
      if (c.req.method === "GET")
        return c.json({
          agentId: a.agentId,
          channelId: a.channelId,
          tool: a.tool,
          title: a.title,
          content,
          expiresAt: a.expiresAt,
          revision: digest(expected),
        });
      const input = z
        .object({ decision: z.enum(["approve", "refuse"]), revision: z.literal(digest(expected)) })
        .safeParse(await c.req.json());
      if (!input.success) return c.body(null, 409);
      await decideApproval({ db, pubsub: deps.adapters.pubsub }, actor, org, id, {
        decision: input.data.decision,
        expected,
      });
      return c.json({ ok: true });
    },
  );
  return app;
}
