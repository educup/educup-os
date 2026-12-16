import { readSupportCase, supportDetail, supportQueue } from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const params = OrgParams.extend({ connectionId: z.uuid() });
const path = "/organizations/{orgId}/support/{connectionId}/conversations";
const common = { tags: ["Support"], security };
const receipt = z.strictObject({ externalId: z.string().min(1), version: z.number().int().positive() });
const summary = receipt.extend({
  title: z.string(),
  state: z.string(),
  updatedAt: z.iso.datetime(),
  canReadDetail: z.boolean(),
  unread: z.boolean(),
});

export function supportInboxRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.openapi(
    createRoute({
      ...common,
      method: "get",
      path,
      summary: "List the operator's visible support conversations",
      request: {
        params,
        query: z
          .object({ before: z.iso.datetime().optional(), beforeId: z.string().min(1).optional() })
          .refine((q) => Boolean(q.before) === Boolean(q.beforeId)),
      },
      responses: { 200: json(z.object({ conversations: z.array(summary) })), ...errors },
    }),
    async (c) => {
      const { before, beforeId } = c.req.valid("query");
      const rows = await supportQueue(
        deps.db,
        { ...c.req.valid("param"), userId: c.get("user").id },
        before && beforeId ? { updatedAt: new Date(before), externalId: beforeId } : undefined,
      );
      c.header("Cache-Control", "private, no-store");
      return c.json({ conversations: rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })) }, 200);
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "post",
      path: `${path}/read`,
      summary: "Mark one observed support conversation version read",
      request: { params, body: body(receipt) },
      responses: { 200: json(z.object({ read: z.boolean() })), ...errors },
    }),
    async (c) => {
      const { externalId, version } = c.req.valid("json");
      return c.json(
        {
          read: await readSupportCase(
            deps.db,
            { ...c.req.valid("param"), userId: c.get("user").id },
            externalId,
            version,
          ),
        },
        200,
      );
    },
  );
  app.openapi(
    createRoute({
      ...common,
      method: "get",
      path: `${path}/{externalId}`,
      summary: "Read one authorized page of Intercom conversation parts",
      request: {
        params: params.extend({ externalId: z.string().regex(/^\d+$/) }),
        query: z.object({
          version: z.coerce.number().int().positive(),
          page: z.coerce.number().int().positive().default(1),
        }),
      },
      responses: {
        200: json(
          z.object({
            parts: z.array(
              z.object({ id: z.string(), type: z.string(), body: z.string().nullable(), createdAt: z.iso.datetime() }),
            ),
            next: z.number().nullable(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { page, version } = c.req.valid("query");
      c.header("Cache-Control", "private, no-store");
      return c.json(
        await supportDetail(
          { db: deps.db, keyWrappers: [deps.adapters.keyWrapper], http: deps.extras?.http },
          { ...c.req.valid("param"), userId: c.get("user").id, version },
          page,
          c.req.raw.signal,
        ),
        200,
      );
    },
  );
  return app;
}
