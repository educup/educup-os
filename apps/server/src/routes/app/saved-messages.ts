import { keepMessage, keptStates, listSavedMessages } from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Saved messages"];

const Kept = z
  .object({
    messageId: z.uuid(),
    saved: z.boolean(),
    remindAt: z.string().nullable().openapi({ description: "When you are reminded of it; null: no reminder." }),
  })
  .openapi("KeptMessage");

const SavedMessage = Kept.extend({
  channelId: z.uuid(),
  threadId: z.uuid().nullable(),
  author: z.object({ type: z.enum(["person", "agent"]), id: z.string().nullable() }),
  text: z.string().openapi({ description: "Its first words; empty for a confidential message." }),
  media: z.enum(["gif", "sticker", "voice"]).optional(),
  meta: z.record(z.string(), z.unknown()).optional().openapi({ description: "A text the server wrote, to translate." }),
  createdAt: z.string().openapi({ description: "When it was written." }),
  keptAt: z.string().openapi({ description: "When you saved it or set its reminder." }),
}).openapi("SavedMessage");

/** Messages a person keeps for themselves (ADR 0332): nobody else reads that they do. */
export function savedMessageRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const nd = { db, pubsub: adapters.pubsub };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/saved-messages",
      tags,
      security,
      summary: "The messages you saved or are to be reminded of, the last kept first",
      description: "One deleted, or in a conversation you no longer read, is left out.",
      request: {
        params: OrgParams,
        query: z.object({
          scope: z
            .string()
            .max(180)
            .regex(/^(threads|channel:[\w-]+|(?:user|agent)(?::[\w-]+)?)$/)
            .optional()
            .openapi({ description: "Only those from one source, named as the inbox's." }),
          cursor: z.string().max(400).optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(SavedMessage), nextCursor: z.string().nullable() }), "Saved messages"),
        ...errors,
      },
    }),
    async (c) => {
      const page = await listSavedMessages(db, c.get("user").id, c.req.valid("param").orgId, c.req.valid("query"));
      return c.json(
        { ...page, items: page.items.map((i) => ({ ...i, meta: i.meta as Record<string, unknown> | undefined })) },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/saved-messages/state",
      tags,
      security,
      summary: "Which messages you keep, without their words",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ items: z.array(Kept) }), "Kept messages"), ...errors },
    }),
    async (c) => c.json({ items: await keptStates(db, c.get("user").id, c.req.valid("param").orgId) }, 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/saved-messages/{messageId}",
      tags,
      security,
      summary: "Save a message or let it go, and set or take back its reminder",
      description: "Only what is given changes. Not saved and with no reminder, it is no longer kept.",
      request: {
        params: OrgParams.extend({ messageId: z.uuid() }),
        body: body(
          z.object({
            saved: z.boolean().optional(),
            remindAt: z.iso.datetime({ offset: true }).nullable().optional(),
          }),
        ),
      },
      responses: { 200: json(Kept), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const { saved, remindAt } = c.req.valid("json");
      const state = await keepMessage(nd, c.get("user").id, orgId, messageId, {
        saved,
        remindAt: typeof remindAt === "string" ? new Date(remindAt) : remindAt,
      });
      return c.json(state, 200);
    },
  );
  return app;
}
