import {
  createNamedIssuesView,
  deleteNamedIssuesView,
  ISSUE_VIEW_NAME_MAX,
  keepNamedIssuesView,
  listNamedIssuesViews,
  MY_ISSUES_VIEW,
  openNamedIssuesView,
  updateNamedIssuesView,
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
import { IssuesView } from "./management";

const tags = ["Issues"];
const ViewParams = OrgParams.extend({ viewId: z.uuid() });
/** The routes that take "My view" too, by its own id. */
const AnyViewParams = OrgParams.extend({ viewId: z.union([z.uuid(), z.literal(MY_ISSUES_VIEW)]) });
const Name = z.string().trim().min(1).max(ISSUE_VIEW_NAME_MAX);

const NamedIssuesView = z
  .object({
    id: z.string().openapi({ description: "A view's id, or `mine` for the one everybody has." }),
    projectId: z.uuid().nullable().openapi({ description: "The project it is saved over; null: every task." }),
    name: z.string().openapi({ description: "Empty: your own view, never named." }),
    private: z.boolean().openapi({ description: "Only yours: nobody else learns of it." }),
    view: IssuesView.openapi({ description: "As saved." }),
    mine: IssuesView.openapi({
      description: "As you have it now: with your unsaved changes, folded groups and column widths.",
    }),
    open: z.boolean().openapi({ description: "The one you opened last of its project." }),
  })
  .openapi("NamedIssuesView");

/** Tasks' named views (ADR 0333): the tabs over the board, the workspace's and each person's own. */
export function issueViewRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const vd = { db, pubsub: adapters.pubsub };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issue-views",
      tags,
      security,
      summary: "The named views of the tasks, in the tabs' order",
      description:
        "The workspace's, but for those over a project you don't see, and your own. `own` is the view everybody has, theirs alone and never deleted; `index`: how many of the others stand before it. `opened`: the one you opened last.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            views: z.array(NamedIssuesView),
            own: NamedIssuesView.extend({ index: z.number().int() }),
            opened: z.string(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => c.json(await listNamedIssuesViews(db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-views",
      tags,
      security,
      summary: "Save a way of looking at the tasks as a named view",
      description:
        "Whoever may create tasks makes one for the workspace, any member one of their own. The project is `view.project`; `projectId`, where it is sent, decides instead. `issue_view.too_many`: no more fit.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: Name,
            projectId: z.uuid().nullable().optional(),
            private: z.boolean().default(false),
            view: IssuesView,
          }),
        ),
      },
      responses: { 201: json(NamedIssuesView, "Created"), ...errors },
    }),
    async (c) =>
      c.json(await createNamedIssuesView(vd, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")), 201),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/issue-views/open",
      tags,
      security,
      summary: "Remember the view you opened last",
      description:
        "`viewId` null: your own view, `projectId` the project you were looking at. Yours alone, on every device.",
      request: {
        params: OrgParams,
        body: body(z.object({ projectId: z.uuid().nullable(), viewId: z.uuid().nullable() })),
      },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      await openNamedIssuesView(db, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/issue-views/{viewId}",
      tags,
      security,
      summary: "Rename a view, save a configuration in it, move its tab or change who sees it",
      description:
        "The workspace's views are changed by whoever may create tasks, a private one by its owner alone. `view` takes your unsaved changes with it. `private` true makes it yours alone and takes it from everyone else. `mine` is your own view, always private.",
      request: {
        params: AnyViewParams,
        body: body(
          z.object({
            name: Name.optional(),
            view: IssuesView.optional(),
            private: z.boolean().optional(),
            move: z.enum(["left", "right"]).optional().openapi({ description: "One tab to that side." }),
          }),
        ),
      },
      responses: { 200: json(NamedIssuesView), ...errors },
    }),
    async (c) => {
      const { orgId, viewId } = c.req.valid("param");
      return c.json(await updateNamedIssuesView(vd, c.get("user").id, orgId, viewId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/issue-views/{viewId}",
      tags,
      security,
      summary: "Delete a view",
      request: { params: ViewParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, viewId } = c.req.valid("param");
      await deleteNamedIssuesView(vd, c.get("user").id, orgId, viewId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/issue-views/{viewId}/mine",
      tags,
      security,
      summary: "Keep how you look at a view, without saving it for anyone else",
      description: "The whole configuration on your screen. Sent as saved, you have no unsaved changes left.",
      request: { params: AnyViewParams, body: body(z.object({ view: IssuesView })) },
      responses: { 200: json(NamedIssuesView), ...errors },
    }),
    async (c) => {
      const { orgId, viewId } = c.req.valid("param");
      return c.json(await keepNamedIssuesView(db, c.get("user").id, orgId, viewId, c.req.valid("json").view), 200);
    },
  );
  return app;
}
