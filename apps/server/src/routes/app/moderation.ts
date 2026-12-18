import {
  blockedPeople,
  moderationQueue,
  reportAbuse,
  resolveAbuse,
  restoreMemberAccess,
  setPersonBlock,
  TooManyError,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Moderation"];
const person = z.string().min(1).max(256);
const queue = z.object({
  reports: z.array(
    z.object({
      canDelete: z.boolean(),
      canSuspend: z.boolean(),
      id: z.uuid(),
      createdAt: z.string(),
      reason: z.string(),
      reporterName: z.string(),
      targetName: z.string(),
      userId: z.string().nullable(),
      messageId: z.uuid().nullable(),
      body: z.string().nullable(),
    }),
  ),
  suspended: z.array(z.object({ userId: z.string(), name: z.string() })),
});

export function moderationRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const services = { db, pubsub: adapters.pubsub };
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/moderation/blocks",
      tags,
      security,
      summary: "List people you blocked",
      request: { params: OrgParams },
      responses: { 200: json(z.array(z.string())), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      return c.json(await blockedPeople(db, actor, orgId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/moderation/queue",
      tags,
      security,
      summary: "Review pending reports and suspensions",
      request: { params: OrgParams },
      responses: { 200: json(queue), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      return c.json(await moderationQueue(db, actor, orgId), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/moderation/report",
      tags,
      security,
      summary: "Report a message or person",
      request: {
        params: OrgParams,
        body: body(
          z
            .object({
              messageId: z.uuid().optional(),
              userId: person.optional(),
              reason: z.string().trim().min(1).max(1000),
            })
            .strict(),
        ),
      },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      const input = c.req.valid("json");
      const quota = await adapters.rateLimiter.consume(`moderation:${orgId}:${actor}`, {
        limit: 30,
        windowMs: 3600000,
      });
      if (!quota.allowed) throw new TooManyError("Too many reports. Try again later.");
      await reportAbuse(db, actor, orgId, input);
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/moderation/block",
      tags,
      security,
      summary: "Set your direct message block",
      request: { params: OrgParams, body: body(z.object({ userId: person, blocked: z.boolean() }).strict()) },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      const input = c.req.valid("json");
      await setPersonBlock(db, actor, orgId, input.userId, input.blocked);
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/moderation/resolve",
      tags,
      security,
      summary: "Resolve a report",
      request: {
        params: OrgParams,
        body: body(z.object({ id: z.uuid(), action: z.enum(["dismiss", "delete", "suspend"]) }).strict()),
      },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      const input = c.req.valid("json");
      await resolveAbuse(services, actor, orgId, input.id, input.action);
      deps.wakeWorkers?.();
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/moderation/restore",
      tags,
      security,
      summary: "Restore a suspended member",
      request: { params: OrgParams, body: body(z.object({ userId: person }).strict()) },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const actor = c.get("user").id;
      const input = c.req.valid("json");
      await restoreMemberAccess(services, actor, orgId, input.userId);
      return c.body(null, 204);
    },
  );
  return app;
}
