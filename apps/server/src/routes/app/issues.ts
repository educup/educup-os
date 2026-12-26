import { and, eq, isNull, schema } from "@agenteschat/db";
import {
  askAgentToImplement,
  boardAuthority,
  commentIssue,
  configurePrivateSync,
  connectTeamBoard,
  countIdleIssues,
  createGitHubProject,
  createIssue,
  createIssueColumn,
  createIssueProject,
  deleteIssue,
  deleteIssueColumn,
  deleteIssueProject,
  discoverGitHubProjects,
  ForbiddenError,
  getIssue,
  getIssueDetail,
  githubProjects,
  type IssueDeps,
  issueFromMessage,
  listIssueActivity,
  listIssueColumns,
  listIssueProjects,
  listIssueSprints,
  listIssues,
  listProjectConflicts,
  managePrivateSync,
  manageTeamBoard,
  matchTeamBoard,
  openTaskConversation,
  PROJECT_NAME_MAX,
  planTeamBoard,
  previewProject,
  privateBoard,
  privateProjectDetails,
  privateProjectReader,
  privateProjectView,
  projectConfirmation,
  projectHeldElsewhere,
  projectSyncStatus,
  publishOrgEvent,
  publishProjectTask,
  ROLE_COLORS,
  reconcileTitles,
  resolveProjectConflict,
  SPRINT_DAYS_MAX,
  SPRINT_NAME_MAX,
  SPRINTS_MAX,
  saveIssueSprints,
  scanProject,
  scopeCounter,
  setCriterion,
  setIssueAudience,
  setProjectSyncState,
  teamBoardStatus,
  teamDescriptions,
  updateIssue,
  updateIssueColumn,
  updateIssueProject,
  updatePrivateProjectTitle,
  ValidationError,
  writePrivateProject,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiError, errorResponse } from "../../http/errors";
import { githubAccess } from "../github-app";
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
import { registerGitHubComments } from "./github-comments";
import { requirePublicTaskLinks } from "./github-task-links";
import { githubDevelopment } from "./link-previews";
import { AudienceChoice, WorkView } from "./schemas";

const tags = ["Issues"];
const Actor = z.object({ type: z.enum(["person", "agent"]), id: z.string() });
/** Who has a task (ADR 0188): the whole list, in order. */
const Assignees = z.array(Actor).max(20);
const Status = z.enum(["todo", "in_progress", "in_review", "done", "canceled"]);
const Priority = z.enum(["low", "normal", "high"]);
const GithubUrl = z
  .string()
  .max(500)
  .nullable()
  .openapi({ description: "The GitHub issue or pull request this task is about (`null` removes it)." });
const GithubRepository = z
  .object({
    id: z.string().min(1).max(128),
    confirmPublic: z.boolean().optional().openapi({ description: "The person saw that anyone can read it." }),
  })
  .strict()
  .openapi({
    description:
      "In a project that syncs with GitHub (`github-team`): the repository its issue is made in. Left out: the project's own. `issue.board_public`: a public one not confirmed.",
  });
const DueDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();

const ProjectColor = z.enum(ROLE_COLORS);
const ProjectRef = z
  .object({
    id: z.uuid(),
    name: z.string(),
    color: z.string().openapi({ description: "One of the roles' colors." }),
    archived: z.boolean().openapi({ description: "Offered to no new task. Its tasks keep it." }),
  })
  .openapi("IssueProjectRef");
const Project = ProjectRef.extend({
  open: z.number().int().openapi({ description: "Open tasks in it that you see." }),
}).openapi("IssueProject");
const ProjectId = z
  .uuid()
  .nullable()
  .openapi({ description: "The task's one project (`null`: none). An archived project takes no new task." });
const SprintRef = z
  .object({
    id: z.uuid(),
    name: z.string(),
    startDate: z.string().openapi({ description: "Its first day, `YYYY-MM-DD`." }),
    days: z.number().int().openapi({ description: "How many days it lasts." }),
  })
  .openapi("IssueSprintRef");
const FieldOption = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string().openapi({ description: "One of the roles' colors, or `#rrggbb`." }),
  level: Priority.optional().openapi({ description: "Of a priority: which of the workspace's three it reads as." }),
});
const FieldValue = z
  .object({ id: z.uuid(), kind: z.enum(["priority", "select"]), name: z.string(), value: FieldOption })
  .openapi("IssueFieldValue");
const FieldChoices = z.record(z.uuid(), z.string().max(128).nullable()).openapi({
  description:
    "The option chosen in each of its project's fields, by the field's id (`null` clears it). A field left out stays.",
});
const SprintId = z
  .uuid()
  .nullable()
  .openapi({ description: "The task's sprint, one of its project's (`null`: none). Another project takes it out." });
const ProjectFilter = z
  .union([z.uuid(), z.literal("none")])
  .optional()
  .openapi({ description: "Only that project's tasks. `none`: the ones with no project." });
const ProjectParams = OrgParams.extend({ projectId: z.uuid() });

const ConversationRef = z.object({
  channelId: z.uuid().openapi({ description: "The conversation's own channel (kind `task`): the chat's routes." }),
  rootId: z.uuid().openapi({ description: "The thread's root: replies go to it (`threadId`)." }),
});
const Conversation = ConversationRef.extend({
  count: z.number().int().openapi({ description: "Messages in it." }),
  lastAt: z.string().nullable(),
  participants: z.array(Actor).openapi({ description: "The first ones to write, oldest first (at most 5)." }),
  working: z.boolean().openapi({ description: "An agent's turn is live in it." }),
});

const Issue = z
  .object({
    id: z.uuid(),
    number: z.number(),
    title: z.string(),
    description: z.string(),
    status: Status,
    columnId: z.uuid().nullable().openapi({ description: "Its board column, always one of its stage." }),
    boardRank: z.number().openapi({ description: "Order inside the column, lowest first." }),
    priority: Priority,
    project: ProjectRef.nullable(),
    sprint: SprintRef.nullable(),
    fields: z.array(FieldValue).openapi({
      description: "What it has in the fields its GitHub project brings, its own priority scale among them.",
    }),
    assignees: z.array(Actor).openapi({
      description:
        "Who has it, in order: people and agents; empty: nobody. The first agent answers what names nobody in its conversation.",
    }),
    labels: z.array(z.string()),
    dueDate: z.string().nullable(),
    criteria: z.array(
      z.object({ id: z.string(), text: z.string(), done: z.boolean(), doneBy: Actor.nullable().optional() }),
    ),
    createdBy: Actor,
    source: z.record(z.string(), z.unknown()),
    channelId: z.uuid().nullable(),
    audience: z
      .object({
        mode: z.enum(["everyone", "people"]),
        userIds: z.array(z.string()),
        channelId: z.uuid().nullable().openapi({
          description: "Those people are whoever is in this conversation now, a DM or a private channel.",
        }),
      })
      .openapi({ description: "Who sees it besides administrators (ADR 0151)." }),
    parentIssueId: z.uuid().nullable().openapi({ description: "The issue this one is a sub-issue of." }),
    after: z
      .object({ id: z.uuid(), number: z.number(), title: z.string().nullable(), status: Status })
      .nullable()
      .openapi({
        description:
          'The task this one waits on ("Depois de"): its first agent starts on its own when that one is done or its PR merges. `title` is null when that task reaches fewer people than this one.',
      }),
    pullRequests: z.array(
      z.object({
        number: z.number(),
        url: z.string(),
        openedBy: Actor.nullable(),
        state: z.enum(["merged", "closed"]).optional().openapi({
          description: "How it ended on GitHub, once the server heard; none while it is open.",
        }),
      }),
    ),
    githubSync: z
      .object({
        state: z.enum(["active", "completed", "paused", "disconnected", "conflict", "pending", "error"]),
        draft: z.boolean(),
        lastSuccess: z.string().nullable(),
      })
      .optional(),
    githubUrl: z.string().nullable(),
    mergePolicy: z.enum(["manual", "any", "all"]),
    artifacts: z.array(z.object({ id: z.uuid(), title: z.string(), createdBy: Actor })),
    work: z
      .object({
        agentId: z.uuid(),
        runId: z.uuid().nullable(),
        state: z.enum(["running", "waiting_approval", "waiting_input", "stalled"]),
        background: z
          .boolean()
          .optional()
          .openapi({ description: "The live run is a routine's: stopped, it can't be continued." }),
        since: z.string(),
        steps: z.array(
          z.object({
            tool: z.string(),
            detail: z.string().optional(),
            at: z.string(),
            outcome: z
              .enum(["refused", "waiting"])
              .optional()
              .openapi({ description: "A computer command's check: refused, or still waiting on a person." }),
          }),
        ),
        reason: z.enum(["failed", "canceled", "budget"]).optional(),
      })
      .nullable()
      .openapi({
        description:
          "The assigned agent's work, from its runs: live (running, waiting) or stalled (in progress, no run alive).",
      }),
    blocked: z.object({ reason: z.string(), since: z.string(), text: z.string().optional() }).nullable().openapi({
      description: "Background work stopped on something (ADR 0121): a badge, the card stays in its stage.",
    }),
    backgroundWork: WorkView.nullable().openapi({
      description: "The agent's background work this card tracks: its plan, last update and line (ADR 0121).",
    }),
    conversation: Conversation.nullable().openapi({
      description: "Its conversation (ADR 0145), once opened or written: a thread the chat's routes read and post to.",
    }),
    idleSince: z.string().nullable().openapi({
      description:
        "When it last changed, once nobody touched it for a month and nothing holds it (work on it, a sub-task, a merge).",
    }),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Issue");

const IssueDetail = Issue.extend({
  subIssues: z.array(
    z.object({ id: z.uuid(), number: z.number(), title: z.string(), status: Status, assignees: z.array(Actor) }),
  ),
}).openapi("IssueDetail");

const Activity = z
  .object({
    id: z.uuid(),
    kind: z.enum(["comment", "event"]),
    author: Actor,
    text: z.string(),
    event: z.string().optional(),
    textCode: z.string().optional(),
    textParams: z.record(z.string(), z.string()).optional(),
    assignee: Actor.optional().openapi({
      description: "An `assigned` event: who was put on the task, or taken off it (`textCode` `unassigned`).",
    }),
    auto: z.boolean().optional().openapi({ description: "The system moved it on its own (runs and PRs)." }),
    attachments: z.array(z.object({ id: z.uuid(), title: z.string() })).optional(),
    createdAt: z.string(),
  })
  .openapi("IssueActivity");

const IssueParams = OrgParams.extend({ issueId: z.uuid() });

const Column = z
  .object({
    id: z.uuid(),
    stage: Status,
    name: z.string().nullable().openapi({ description: "Null: the stage's own name, in the reader's language." }),
    position: z.number(),
  })
  .openapi("IssueColumn");
const Columns = z.object({
  columns: z.array(Column).openapi({ description: "Board order: by stage, then position." }),
});
const ColumnParams = OrgParams.extend({ columnId: z.uuid() });

/** Native issues: numbers per org, acceptance criteria, activity, "ask an agent to implement". */
/** A GitHub Project that a live connection of another Tasks project holds: say so, never a bare permission error. */
const connectedElsewhere = (c: Context) =>
  apiError(
    c,
    409,
    "project.connected_elsewhere",
    "This GitHub project is already connected to another project. Disconnect it there first.",
  );

export function issueRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  registerGitHubComments(app, deps);
  const issues: IssueDeps = { db, pubsub: adapters.pubsub };
  const person = (userId: string) => ({ type: "person" as const, userId });
  const installation = z.string().regex(/^[1-9][0-9]{0,18}$/);
  const terms = z.array(z.string().trim().min(1).max(256)).max(100).optional();
  const scopeSchema = z
    .object({
      kind: z.enum(["active", "current", "future", "since", "all", "custom"]),
      since: z.iso.date().optional(),
      states: terms,
      sprints: terms,
      labels: terms,
    })
    .strict()
    .refine((s) => s.kind !== "since" || !!s.since);
  const nodeId = z.string().min(1).max(128);
  const direction = z.enum(["inbound", "outbound", "both", "off"]);
  const field = z.object({ id: nodeId, direction }).strict();
  const selectField = field.extend({ options: z.record(z.string().max(32), nodeId) });
  const mappings = z
    .object({
      column: field.extend({ options: z.record(z.uuid(), nodeId) }).optional(),
      repositoryPolicy: z.enum(["local", "draft", "required"]).optional(),
      defaultDestination: nodeId.optional(),
      parent: z.enum(["inbound", "both", "off"]).optional(),
      assignees: z.enum(["inbound", "both", "off"]).optional(),
      labels: z
        .object({
          direction,
          byRepository: z.record(
            nodeId,
            z.record(z.string().min(1).max(40), nodeId).refine((v) => Object.keys(v).length <= 20),
          ),
        })
        .strict()
        .optional(),
      includeDrafts: z.boolean().optional(),
      publishIssueState: z.boolean().optional(),
      iteration: nodeId.optional(),
      description: direction.optional(),
      dueDate: field.optional(),
      priority: selectField.optional(),
      status: selectField.optional(),
    })
    .strict()
    .refine(
      (value) =>
        !(value.column && value.status) &&
        ["priority", "status"].every((key) => {
          const options = value[key as "priority" | "status"]?.options ?? {};
          const allowed =
            key === "priority" ? ["low", "normal", "high"] : ["todo", "in_progress", "in_review", "done", "canceled"];
          return (
            Object.keys(options).every((k) => allowed.includes(k)) &&
            new Set(Object.values(options)).size === Object.keys(options).length
          );
        }),
    );
  const projectAccess = () => {
    const gh = githubAccess(deps);
    return { app: () => gh.app, http: { ...gh.http, clientSecret: gh.app?.clientSecret } };
  };
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-board",
      tags,
      security,
      summary: "Read or configure a private project board",
      request: {
        params: ProjectParams,
        body: body(
          z.union([
            z.object({ read: z.literal(true) }).strict(),
            z.object({ action: z.literal("status") }).strict(),
            z.object({ action: z.enum(["sync", "pause", "resume", "disconnect"]), revision: z.uuid() }).strict(),
            z
              .object({
                installation,
                number: z.number().int().positive(),
                remoteProject: nodeId,
                mode: z.enum(["once", "inbound", "two-way"]),
                audience: z.enum(["github", "team"]),
                members: z.array(z.string().min(1).max(128)).max(200),
                scope: scopeSchema.optional(),
                repositories: z.array(nodeId).min(1).max(100),
                agents: z.enum(["disabled", "read", "inherit"]),
                columns: z.record(nodeId, z.uuid()).optional(),
                confirm: z.literal(true),
              })
              .strict(),
          ]),
        ),
      },
      responses: {
        200: json(
          z.object({
            connection: z
              .object({
                revision: z.string(),
                state: z.string(),
                mode: z.string(),
                audience: z.string(),
                agents: z.string(),
                failed: z.boolean(),
              })
              .nullable()
              .optional(),
            board: z
              .object({
                repositories: z.array(z.string()),
                state: z.string(),
                statuses: z.array(z.object({ id: nodeId, name: z.string(), column: z.string().nullable() })),
                items: z.array(
                  z.object({
                    id: z.string(),
                    title: z.string(),
                    status: z.string().nullable(),
                    cursor: z.string().optional(),
                    repository: z.string(),
                    url: z.string(),
                  }),
                ),
                editor: z
                  .object({
                    installation,
                    remoteProject: nodeId,
                    number: z.number(),
                    destinations: z.array(z.object({ id: z.string(), name: z.string() })),
                  })
                  .optional(),
                mode: z.string(),
                audience: z.string(),
                agents: z.string(),
              })
              .nullable(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const ctx = { ...c.req.valid("param"), actorId: c.get("user").id },
        input = c.req.valid("json");
      if (!(await adapters.rateLimiter.consume(`private-board:${ctx.actorId}`, { limit: 30, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      const deps = { db, wrapper: adapters.keyWrapper, access: projectAccess() };
      try {
        if ("read" in input) return c.json({ board: await privateBoard(deps, ctx) }, 200);
        if ("action" in input) {
          const connection = await managePrivateSync(db, ctx, input);
          if (input.action === "status") return c.json({ board: null, connection }, 200);
        } else await configurePrivateSync(deps, ctx, input);
        await publishOrgEvent(adapters.pubsub, {
          type: "org.broadcast",
          orgId: ctx.orgId,
          event: { type: "github.access" },
        });
        return c.json({ board: null }, 200);
      } catch (err) {
        if (err instanceof Error && err.message === "project.connected_elsewhere") return connectedElsewhere(c);
        throw new ForbiddenError();
      }
    },
  );
  const TeamRepositories = z.array(z.object({ id: nodeId, name: z.string(), private: z.boolean() }));
  const TeamAccounts = z.array(
    z.object({ id: nodeId, login: z.string(), name: z.string().nullable(), userId: z.string().nullable() }),
  );
  const StageOrColumn = z.union([
    z.object({ columnId: z.uuid() }).strict(),
    z.object({ stage: Status }).strict().openapi({ description: "A new column of the status's name in this stage." }),
  ]);
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-team",
      tags,
      security,
      summary: "Share a GitHub Project as tasks that sync both ways",
      description:
        "`status`: the connection, for whoever its tasks are shared with (the new task's form reads its repositories). `plan`: what connecting would do, nothing written. `connect`, `pause`, `resume`, `sync`, `disconnect`: administrators who manage connections. So is `people`: the GitHub accounts that can have an issue and whose each is, after replacing every match when `people` is given. Connecting shares every open issue of the chosen repositories with the chosen roles and people.",
      request: {
        params: ProjectParams,
        body: body(
          z.union([
            z.object({ action: z.enum(["status", "sync", "pause", "resume", "disconnect"]) }).strict(),
            z.object({ action: z.literal("descriptions") }).strict(),
            z
              .object({
                action: z.literal("resolveDescription"),
                taskId: z.uuid(),
                revision: z.string().min(1).max(256),
                description: z.string().max(50000),
              })
              .strict(),
            z.object({ action: z.literal("plan"), installation, number: z.number().int().positive() }).strict(),
            z
              .object({ action: z.literal("people"), people: z.record(z.string().max(128), nodeId).optional() })
              .strict(),
            z
              .object({
                action: z.literal("connect"),
                installation,
                number: z.number().int().positive(),
                remoteProject: nodeId,
                audience: z
                  .object({ roleIds: z.array(z.uuid()).max(50), userIds: z.array(z.string().max(128)).max(200) })
                  .strict(),
                repositories: z.array(nodeId).min(1).max(1000),
                defaultRepository: nodeId,
                statuses: z.record(nodeId, StageOrColumn),
                priorities: z.record(nodeId, Priority),
                people: z.record(z.string().max(128), nodeId),
                confirm: z.literal(true),
              })
              .strict(),
          ]),
        ),
      },
      responses: {
        200: json(
          z.object({
            status: z
              .object({
                state: z.string(),
                number: z.number(),
                failures: z.number(),
                lastSuccess: z.string().nullable(),
                syncing: z.boolean(),
                repositories: TeamRepositories,
                defaultRepository: nodeId,
                audience: z.object({ roleIds: z.array(z.string()), userIds: z.array(z.string()) }),
                tasks: z.number(),
              })
              .nullable()
              .optional(),
            plan: z
              .object({
                remoteProject: nodeId,
                title: z.string(),
                public: z.boolean(),
                open: z.number(),
                repositories: TeamRepositories,
                statuses: z.array(
                  z.object({ id: nodeId, name: z.string(), columnId: z.uuid().nullable(), stage: Status }),
                ),
                priorities: z.array(z.object({ id: nodeId, name: z.string(), priority: Priority })),
                sprint: z.object({ id: nodeId, name: z.string() }).nullable(),
                accounts: TeamAccounts,
              })
              .optional(),
            accounts: TeamAccounts.optional(),
            descriptions: z
              .array(
                z.object({
                  taskId: z.string(),
                  number: z.number(),
                  revision: z.string(),
                  local: z.string(),
                  remote: z.string(),
                }),
              )
              .optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const who = { ...c.req.valid("param"), actorId: c.get("user").id };
      const input = c.req.valid("json");
      if (!(await adapters.rateLimiter.consume(`team-board:${who.actorId}`, { limit: 30, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      const connector = { db, wrapper: adapters.keyWrapper, access: projectAccess(), pubsub: adapters.pubsub };
      try {
        if (input.action === "status") return c.json({ status: await teamBoardStatus(connector, who) }, 200);
        if (input.action === "descriptions" || input.action === "resolveDescription") {
          const descriptions = await teamDescriptions(
            connector,
            who,
            input.action === "resolveDescription" ? input : undefined,
          );
          return c.json({ descriptions }, 200);
        }
        if (input.action === "plan") {
          const { installation, number } = input;
          return c.json({ plan: await planTeamBoard(connector, who, { installation, number }) }, 200);
        }
        if (input.action === "people")
          return c.json({ accounts: await matchTeamBoard(connector, who, input.people) }, 200);
        const status =
          input.action === "connect"
            ? await connectTeamBoard(connector, who, { installation: input.installation, number: input.number }, input)
            : await manageTeamBoard(connector, who, input.action);
        await publishOrgEvent(adapters.pubsub, {
          type: "org.broadcast",
          orgId: who.orgId,
          event: { type: "github.access" },
        });
        return c.json({ status }, 200);
      } catch (err) {
        if (err instanceof Error && err.message === "project.connected_elsewhere") return connectedElsewhere(c);
        // What the person can fix is said; anything else about a private project stays unsaid.
        if (err instanceof ValidationError) throw err;
        throw new ForbiddenError();
      }
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-create",
      tags,
      security,
      summary: "Create a GitHub organization Project after confirming its title and visibility",
      request: {
        params: ProjectParams,
        body: body(
          z
            .object({
              installation,
              owner: z.string().min(1).max(100),
              title: z.string().trim().min(1).max(PROJECT_NAME_MAX),
              visibility: z.enum(["public", "private"]),
              confirm: z.literal(true),
            })
            .strict(),
        ),
      },
      responses: {
        200: json(
          z.object({
            stage: z.enum(["ready", "check", "private"]),
            id: z.string().optional(),
            number: z.number().optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const actorId = c.get("user").id;
      if (!(await adapters.rateLimiter.consume("project-create:" + actorId, { limit: 6, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      const result = await createGitHubProject(db, projectAccess(), {
        ...c.req.valid("param"),
        actorId,
        ...c.req.valid("json"),
      }).catch(() => null);
      if (!result) throw new ForbiddenError();
      return c.json(result, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-discover",
      tags,
      security,
      summary: "List GitHub Projects and fields accessible to the installation",
      request: {
        params: ProjectParams,
        body: body(
          z
            .object({
              installation,
              number: z.number().int().positive().optional(),
              cursor: z.string().max(512).optional(),
            })
            .strict(),
        ),
      },
      responses: {
        200: json(
          z.object({
            projects: z.array(z.object({ id: z.string(), number: z.number(), title: z.string() })),
            repositories: z.array(z.object({ id: z.string(), name: z.string() })),
            grants: z
              .object({ issues: z.string(), organization_projects: z.string(), events: z.array(z.string()) })
              .optional(),
            labelsByRepository: z.record(nodeId, z.array(z.object({ id: z.string(), name: z.string() }))).optional(),
            fields: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                dataType: z.string(),
                options: z.array(z.object({ id: z.string(), name: z.string() })),
              }),
            ),
            next: z.string().optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param"),
        actorId = c.get("user").id;
      c.header("Cache-Control", "private, no-store");
      const projects = schema.issueProjects;
      if (
        !(await adapters.rateLimiter.consume("project-discover:" + actorId, { limit: 20, windowMs: 60000 })).allowed ||
        !(
          await db
            .select({ id: projects.id })
            .from(projects)
            .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId), isNull(projects.archivedAt)))
        )[0]
      )
        throw new ForbiddenError();
      const data = await discoverGitHubProjects(db, projectAccess(), { orgId, actorId, ...c.req.valid("json") }).catch(
        () => null,
      );
      if (!data) throw new ForbiddenError();
      return c.json(data, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-publish",
      tags,
      security,
      summary: "Publish one explicitly confirmed task title as an issue or draft",
      request: {
        params: ProjectParams,
        body: body(
          z
            .object({
              installation,
              taskId: z.uuid(),
              destination: nodeId.nullable(),
              expectedTitle: z.string().min(1).max(256),
              asDraft: z.boolean(),
              confirmPublish: z.literal(true),
              convertDraft: z.boolean().optional(),
            })
            .strict(),
        ),
      },
      responses: {
        200: json(z.object({ resourceId: z.string(), itemId: z.string(), url: z.string().nullable() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param"),
        actorId = c.get("user").id;
      c.header("Cache-Control", "private, no-store");
      if (!(await adapters.rateLimiter.consume("project-publish:" + actorId, { limit: 5, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      const data = await publishProjectTask(db, projectAccess(), {
        orgId,
        actorId,
        projectId,
        ...c.req.valid("json"),
      }).catch(() => null);
      if (!data) throw new ForbiddenError();
      return c.json(data, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-private",
      tags,
      security,
      summary: "Read private GitHub Projects in the current viewer's session",
      request: {
        params: ProjectParams,
        body: body(
          z
            .object({
              installation,
              number: z.number().int().positive().optional(),
              remoteProject: nodeId.optional(),
              cursor: z.string().max(512).optional(),
            })
            .strict(),
        ),
      },
      responses: {
        200: json(
          z.object({
            statuses: z.array(z.object({ id: nodeId, name: z.string() })).optional(),
            destinations: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
            projects: z.array(z.object({ id: z.string(), number: z.number(), title: z.string() })),
            items: z.array(
              z.object({
                id: z.string(),
                title: z.string(),
                repository: z.string(),
                editable: z.boolean().optional(),
                url: z.string(),
                status: z.string().nullable(),
              }),
            ),
            next: z.string().optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param"),
        actorId = c.get("user").id,
        input = c.req.valid("json");
      c.header("Cache-Control", "private, no-store");
      const access = projectAccess(),
        clientId = access.app()?.clientId,
        projects = schema.issueProjects;
      if (
        !clientId ||
        !(await adapters.rateLimiter.consume(`project-private:${actorId}`, { limit: 15, windowMs: 60000 })).allowed ||
        !(
          await db
            .select({ id: projects.id })
            .from(projects)
            .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId), isNull(projects.archivedAt)))
        )[0]
      )
        throw new ForbiddenError();
      const read = privateProjectReader(
        db,
        adapters.keyWrapper,
        access.http,
        clientId,
        orgId,
        actorId,
        input.installation,
      );
      const data = await privateProjectView(db, access, read, { orgId, actorId, ...input }).catch(() => null);
      if (!data) throw new ForbiddenError();
      return c.json(data, 200);
    },
  );
  const privatePage = {
    installation,
    number: z.number().int().positive(),
    remoteProject: nodeId,
    cursor: z.string().max(512).optional(),
  };
  const privateTarget = { ...privatePage, issueId: nodeId, url: z.string().max(500) };
  const choice = z.object({ id: nodeId, name: z.string() });
  const githubPerson = z.object({ id: nodeId, login: z.string() });
  const fieldValue = z.union([z.string().max(65536), z.number().finite(), z.null()]);
  const details = z.object({
    issueId: nodeId,
    itemId: nodeId,
    repositoryId: nodeId,
    repository: z.string(),
    url: z.string(),
    title: z.string(),
    body: z.string(),
    updatedAt: z.string(),
    editable: z.boolean(),
    labels: z.array(choice),
    availableLabels: z.array(choice),
    assignees: z.array(githubPerson),
    assignableUsers: z.array(githubPerson),
    fields: z.array(
      choice.extend({
        type: z.enum(["SINGLE_SELECT", "DATE", "TEXT", "NUMBER"]),
        options: z.array(choice),
        value: fieldValue,
      }),
    ),
    comments: z.array(
      z.object({ id: nodeId, author: z.string().nullable(), body: z.string(), createdAt: z.string(), url: z.string() }),
    ),
    hasOlderComments: z.boolean(),
  });
  const confirmed = { operationId: z.string().uuid(), confirm: z.literal(true) };
  const privateWrite = z.union([
    z
      .object({
        ...privateTarget,
        ...confirmed,
        change: z.union([
          z.object({ kind: z.literal("body"), before: z.string().max(65536), value: z.string().max(65536) }).strict(),
          z
            .object({
              kind: z.enum(["labels", "assignees"]),
              before: z.array(nodeId).max(100),
              value: z.array(nodeId).max(100),
            })
            .strict(),
          z.object({ kind: z.literal("field"), fieldId: nodeId, before: fieldValue, value: fieldValue }).strict(),
          z.object({ kind: z.literal("comment"), value: z.string().trim().min(1).max(65536) }).strict(),
        ]),
      })
      .strict(),
    z
      .object({
        ...privatePage,
        ...confirmed,
        change: z
          .object({
            kind: z.literal("create"),
            repositoryId: nodeId,
            repository: z.string().max(256),
            title: z.string().trim().min(1).max(256),
            body: z.string().max(65536),
          })
          .strict(),
      })
      .strict(),
  ]);
  async function activeProject(orgId: string, projectId: string) {
    const projects = schema.issueProjects;
    const [row] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId), isNull(projects.archivedAt)));
    if (!row) throw new ForbiddenError();
  }
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-private-details",
      tags,
      security,
      summary: "Inspect a private issue using current personal and installation access",
      request: { params: ProjectParams, body: body(z.object(privateTarget).strict()) },
      responses: { 200: json(details), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, projectId } = c.req.valid("param"),
        actorId = c.get("user").id,
        input = c.req.valid("json");
      const access = projectAccess(),
        clientId = access.app()?.clientId;
      if (
        !clientId ||
        !(await adapters.rateLimiter.consume("private-details:" + actorId, { limit: 20, windowMs: 60000 })).allowed
      )
        throw new ForbiddenError();
      await activeProject(orgId, projectId);
      const read = privateProjectReader(
        db,
        adapters.keyWrapper,
        access.http,
        clientId,
        orgId,
        actorId,
        input.installation,
      );
      const authority = await boardAuthority(db, { orgId, actorId, projectId }, input, false).catch(() => {
        throw new ForbiddenError();
      });
      const result = await privateProjectDetails(db, access, read, { orgId, actorId, ...input, ...authority }).catch(
        () => null,
      );
      if (!result) throw new ForbiddenError();
      return c.json(result, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-private-write",
      tags,
      security,
      summary: "Apply a confirmed private change as the current GitHub user",
      request: { params: ProjectParams, body: body(privateWrite) },
      responses: { 200: json(z.object({ updated: z.literal(true) })), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, projectId } = c.req.valid("param"),
        actorId = c.get("user").id;
      if (!(await adapters.rateLimiter.consume("private-write:" + actorId, { limit: 10, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      await activeProject(orgId, projectId);
      try {
        return c.json(
          await writePrivateProject(db, projectAccess(), adapters.keyWrapper, {
            ...(await boardAuthority(db, { orgId, actorId, projectId }, c.req.valid("json"), true)),
            projectId,
            orgId,
            actorId,
            ...c.req.valid("json"),
          }),
          200,
        );
      } catch (error) {
        if (error instanceof Error && error.message === "project.denied") throw new ForbiddenError();
        return apiError(c, 409, "project.unconfirmed", "Refresh the project and check GitHub before retrying.");
      }
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-private-title",
      tags,
      security,
      summary: "Confirm one private GitHub issue title change as the signed-in viewer",
      request: {
        params: ProjectParams,
        body: body(
          z
            .object({
              installation,
              number: z.number().int().positive(),
              remoteProject: nodeId,
              cursor: z.string().max(512).optional(),
              issueId: nodeId,
              url: z.string().max(500),
              expectedTitle: z.string().min(1).max(1024),
              title: z.string().min(1).max(256),
              confirm: z.literal(true),
            })
            .strict(),
        ),
      },
      responses: { 200: json(z.object({ updated: z.literal(true) })), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, projectId } = c.req.valid("param");
      const actorId = c.get("user").id;
      const projects = schema.issueProjects;
      if (!(await adapters.rateLimiter.consume("private-title:" + actorId, { limit: 5, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      const [active] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId), isNull(projects.archivedAt)));
      if (!active) throw new ForbiddenError();
      try {
        const result = await updatePrivateProjectTitle(db, projectAccess(), adapters.keyWrapper, {
          ...(await boardAuthority(db, { orgId, actorId, projectId }, c.req.valid("json"), true)),
          orgId,
          actorId,
          ...c.req.valid("json"),
        });
        return c.json(result, 200);
      } catch (error) {
        if (error instanceof Error && error.message === "project.denied") throw new ForbiddenError();
        return apiError(
          c,
          409,
          "project.unconfirmed",
          "Refresh the private view and verify the title on GitHub before retrying.",
        );
      }
    },
  );
  const syncScope = z.object({ installation });
  const syncCommand = z.discriminatedUnion("action", [
    syncScope.extend({ action: z.literal("status") }).strict(),
    syncScope.extend({ action: z.enum(["sync", "pause", "resume", "disconnect"]) }).strict(),
    syncScope.extend({ action: z.literal("conflicts") }).strict(),
    syncScope
      .extend({
        action: z.literal("resolve"),
        delivery: z.string().min(1).max(256),
        choices: z.record(
          z.string().min(1).max(64),
          z.union([z.enum(["local", "remote"]), z.object({ merged: z.string().max(50_000) }).strict()]),
        ),
      })
      .strict(),
  ]);
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-manage",
      tags,
      security,
      summary: "Inspect or manage a GitHub project connection",
      request: { params: ProjectParams, body: body(syncCommand) },
      responses: {
        200: json(
          z.union([
            z.object({ state: z.string() }),
            z.object({ resolved: z.boolean() }),
            z.object({
              conflicts: z.array(
                z.object({
                  delivery: z.string(),
                  taskId: z.string(),
                  fields: z.array(
                    z.object({
                      field: z.string(),
                      base: z.string().nullable().optional(),
                      local: z.string().nullable(),
                      remote: z.string().nullable(),
                    }),
                  ),
                }),
              ),
            }),
            z.object({
              status: z
                .object({
                  mode: z.string(),
                  state: z.string(),
                  version: z.number(),
                  lastSuccess: z.string().nullable(),
                  failures: z.number(),
                  pending: z.boolean(),
                  remoteProject: z.string(),
                  number: z.number(),
                  scope: scopeSchema.optional(),
                  mappings,
                  destinations: z.array(z.string()),
                  draftTaskIds: z.array(z.string()),
                  activity: z.array(z.object({ checkpoint: z.string(), createdAt: z.string(), origin: z.string() })),
                })
                .nullable(),
            }),
          ]),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const input = c.req.valid("json"),
        scope = { ...c.req.valid("param"), actorId: c.get("user").id, installation: input.installation };
      c.header("Cache-Control", "private, no-store");
      if (
        !(await adapters.rateLimiter.consume(`project-manage:${scope.actorId}`, { limit: 30, windowMs: 60000 })).allowed
      )
        throw new ForbiddenError();
      try {
        if (input.action === "status") return c.json({ status: await projectSyncStatus(db, scope) }, 200);
        if (input.action === "conflicts")
          return c.json({ conflicts: await listProjectConflicts(db, projectAccess(), scope) }, 200);
        if (input.action === "resolve")
          return c.json(
            await resolveProjectConflict(db, projectAccess(), {
              ...scope,
              delivery: input.delivery,
              choices: input.choices,
            }),
            200,
          );
        return c.json(await setProjectSyncState(db, { ...scope, action: input.action }), 200);
      } catch {
        throw new ForbiddenError();
      }
    },
  );
  const ProjectPageInput = z.object({
    installation,
    scope: scopeSchema.optional(),
    mappings: mappings.optional(),
    number: z.number().int().positive(),
    remoteProject: z.string().min(1).max(128),
    destinations: z.array(z.string().min(1).max(128)).min(1).max(100),
    cursor: z.string().max(512).optional(),
  });
  function projectReader(
    orgId: string,
    projectId: string,
    input: z.infer<typeof ProjectPageInput>,
    allowTitleWrites: boolean,
    count?: ReturnType<typeof scopeCounter>["add"],
  ) {
    const github = githubAccess(deps);
    const projects = schema.issueProjects;
    return githubProjects(
      db,
      { app: () => github.app, http: github.http },
      {
        scope: input.scope,
        count,
        allowTitleWrites,
        mappings: input.mappings,
        destinations: new Set(input.destinations),
        number: input.number,
        active: async () =>
          !!(
            await db
              .select({ id: projects.id })
              .from(projects)
              .where(and(eq(projects.orgId, orgId), eq(projects.id, projectId), isNull(projects.archivedAt)))
          )[0],
      },
    );
  }
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-scope",
      tags,
      security,
      summary: "Count authorized issues across the entire project before connecting",
      request: {
        params: ProjectParams,
        body: body(
          ProjectPageInput.pick({ installation: true, number: true, remoteProject: true, destinations: true })
            .extend({ scope: scopeSchema, private: z.boolean() })
            .strict(),
        ),
      },
      responses: {
        200: json(z.object({ total: z.number(), included: z.number(), excluded: z.number(), past: z.number() })),
        429: errorResponse("Too many project counts. Retry after the indicated wait."),
        ...errors,
      },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const ctx = { ...c.req.valid("param"), actorId: c.get("user").id };
      const input = c.req.valid("json");
      const quota = await adapters.rateLimiter.consume(`github-scope:${ctx.actorId}`, { limit: 30, windowMs: 60000 });
      if (!quota.allowed) {
        const retryAfterS = Math.max(1, Math.ceil((quota.resetAt.getTime() - Date.now()) / 1000));
        c.header("Retry-After", String(retryAfterS));
        return apiError(c, 429, "rate_limited", "Too many project counts. Try again shortly.", { retryAfterS });
      }
      try {
        if (input.private) {
          const counts = await configurePrivateSync(
            { db, wrapper: adapters.keyWrapper, access: projectAccess() },
            ctx,
            {
              ...input,
              repositories: input.destinations,
              mode: "once",
              audience: "github",
              members: [],
              agents: "disabled",
            },
            true,
          );
          if (!counts) throw new ForbiddenError();
          return c.json(counts, 200);
        }
        const counter = scopeCounter(input.scope);
        const provider = projectReader(ctx.orgId, ctx.projectId, input, false, counter.add);
        const identity = {
          ...ctx,
          connectionId: input.installation,
          remoteProject: input.remoteProject,
          provider: "github",
          version: 1,
        };
        await scanProject(
          (cursor) => provider.items(identity, cursor),
          () => {},
        );
        return c.json(counter.result(), 200);
      } catch {
        throw new ForbiddenError();
      }
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-sync",
      tags,
      security,
      summary: "Confirm one page of public issue titles, with separately confirmed publishing",
      request: {
        params: ProjectParams,
        body: body(
          ProjectPageInput.extend({
            mode: z.enum(["once", "inbound", "two-way"]),
            preview: z.string().regex(/^[0-9a-f]{64}$/),
            confirmImport: z.literal(true),
            publishTitles: z.boolean(),
          }).strict(),
        ),
      },
      responses: {
        200: json(
          z.object({
            created: z.number(),
            updated: z.number(),
            published: z.number(),
            conflicts: z.number(),
            skipped: z.number(),
            next: z.string().optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param");
      const input = c.req.valid("json");
      const actorId = c.get("user").id;
      c.header("Cache-Control", "private, no-store");
      if (
        input.publishTitles !== (input.mode === "two-way") ||
        !(await adapters.rateLimiter.consume("project-sync:" + actorId, { limit: 5, windowMs: 60000 })).allowed
      )
        throw new ForbiddenError();
      const provider = projectReader(orgId, projectId, input, input.publishTitles);
      const result = await reconcileTitles(
        db,
        provider,
        {
          orgId,
          actorId,
          connectionId: input.installation,
          remoteProject: input.remoteProject,
          provider: "github",
          version: 1,
        },
        {
          projectId,
          mode: input.mode,
          scope: input.scope,
          mappings: input.mappings,
          preview: input.preview,
          destinations: input.destinations,
          number: input.number,
          ...(input.cursor ? { cursor: input.cursor } : {}),
        },
      ).catch((err: unknown) => {
        if (err instanceof Error && err.message === "project.denied") throw new ForbiddenError();
        if (err instanceof Error && err.message === "project.stale") return null;
        if (err instanceof Error && err.message === "project.connected_elsewhere") return "elsewhere" as const;
        throw err;
      });
      if (result === "elsewhere") return connectedElsewhere(c);
      if (!result) return apiError(c, 409, "project.stale", "Preview the current page again before confirming.");
      return c.json(result, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects/{projectId}/github-preview",
      tags,
      security,
      summary: "Preview one page of selected public GitHub Project issues without synchronization",
      request: {
        params: ProjectParams,
        body: body(ProjectPageInput.extend({ mode: z.enum(["once", "inbound", "two-way"]).default("once") })),
      },
      responses: {
        200: json(
          z.object({
            items: z.array(z.object({ id: z.string(), fields: z.record(z.string(), z.string().nullable()) })),
            next: z.string().optional(),
            version: z.number(),
            preview: z.string(),
            changes: z.array(z.string()),
            unresolved: z.array(z.number()),
            stateChanges: z.array(z.string().nullable()),
            excluded: z.number().optional(),
            cursor: z.string().optional(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param");
      const input = c.req.valid("json");
      const actorId = c.get("user").id;
      c.header("Cache-Control", "private, no-store");
      if (!(await adapters.rateLimiter.consume("project-preview:" + actorId, { limit: 15, windowMs: 60000 })).allowed)
        throw new ForbiddenError();
      const provider = projectReader(orgId, projectId, input, false);
      const saved = schema.projectIntegrations;
      const [config] = await db
        .select({ cursor: saved.cursor, settings: saved.settings })
        .from(saved)
        .where(
          and(
            eq(saved.orgId, orgId),
            eq(saved.projectId, projectId),
            eq(saved.provider, "github"),
            eq(saved.connectionId, input.installation),
            eq(saved.remoteProject, input.remoteProject),
            eq(saved.state, "active"),
          ),
        );
      const cursor =
        input.cursor ??
        ((config?.settings as { actorId?: string } | undefined)?.actorId === actorId
          ? (config?.cursor ?? undefined)
          : undefined);
      const ctx = {
        orgId,
        actorId,
        connectionId: input.installation,
        remoteProject: input.remoteProject,
        provider: "github",
        version: 1,
      };
      const result = await previewProject(provider, ctx, cursor).catch(() => null);
      if (!result) throw new ForbiddenError();
      // Only to who may read it, and before a mapping is confirmed: a GitHub Project another project's live connection
      // holds is not offered here.
      const scope = { orgId, provider: "github", connectionId: input.installation };
      if (await projectHeldElsewhere(db, scope, input.remoteProject, projectId)) return connectedElsewhere(c);
      const confirmation = await projectConfirmation(db, ctx, { ...input, projectId, cursor }, result);
      return c.json({ ...result, ...confirmation, ...(cursor ? { cursor } : {}) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issues/{issueId}/development",
      tags,
      security,
      summary: "Reader-authorized development activity for visible task links",
      request: { params: IssueParams },
      responses: {
        200: json(
          z.object({
            items: z.array(z.object({ url: z.string(), title: z.string(), description: z.string().nullable() })),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      const viewer = c.get("user").id;
      const task = await getIssue(db, person(viewer), orgId, { id: issueId });
      c.header("Cache-Control", "private, no-store");
      if (!(await adapters.rateLimiter.consume("development:" + viewer, { limit: 15, windowMs: 60000 })).allowed)
        return c.json({ items: [] }, 200);
      const linksOf = (issue: typeof task) =>
        [...new Set([...issue.pullRequests.map((pr) => pr.url), ...(issue.githubUrl ? [issue.githubUrl] : [])])].slice(
          0,
          8,
        );
      const urls = linksOf(task);
      const results = await Promise.all(
        urls.map(async (url) => {
          const item = await githubDevelopment(deps, orgId, viewer, url);
          return item?.title ? { url, title: item.title, description: item.description } : null;
        }),
      );
      const current = linksOf(await getIssue(db, person(viewer), orgId, { id: issueId }));
      return c.json({ items: results.flatMap((item) => (item && current.includes(item.url) ? [item] : [])) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issues",
      tags,
      security,
      summary: "Issues you can see, open ones first",
      request: {
        params: OrgParams,
        query: z.object({
          q: z.string().max(200).optional(),
          status: Status.optional(),
          mine: z.enum(["true", "false"]).optional(),
          parentIssueId: z.uuid().optional(),
          projectId: ProjectFilter,
          idle: z
            .stringbool()
            .optional()
            .openapi({ description: "Only the ones nobody touched for a month (`idleSince`)." }),
        }),
      },
      responses: { 200: json(z.object({ issues: z.array(Issue) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const query = c.req.valid("query");
      const list = await listIssues(db, person(c.get("user").id), orgId, {
        q: query.q,
        status: query.status,
        assignee: query.mine === "true" ? { type: "person", id: c.get("user").id } : undefined,
        parentIssueId: query.parentIssueId,
        projectId: query.projectId,
        idle: query.idle,
      });
      return c.json({ issues: list }, 200);
    },
  );

  // Before the route of one issue, whose id would take "idle".
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issues/idle",
      tags,
      security,
      summary: "How many issues you can see were left untouched for a month",
      request: { params: OrgParams, query: z.object({ projectId: ProjectFilter }) },
      responses: { 200: json(z.object({ count: z.number().int() })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ count: await countIdleIssues(db, c.get("user").id, orgId, c.req.valid("query").projectId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issues/by-number/{number}",
      tags,
      security,
      summary: "An issue by its number (#131)",
      request: { params: OrgParams.extend({ number: z.coerce.number().int().min(1) }) },
      responses: { 200: json(IssueDetail), ...errors },
    }),
    async (c) => {
      const { orgId, number } = c.req.valid("param");
      return c.json(await getIssueDetail(db, person(c.get("user").id), orgId, { number }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issues/{issueId}",
      tags,
      security,
      summary: "An issue, with its sub-issues",
      request: { params: IssueParams },
      responses: { 200: json(IssueDetail), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      return c.json(await getIssueDetail(db, person(c.get("user").id), orgId, { id: issueId }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issues",
      tags,
      security,
      summary: "Create an issue",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            title: z.string().min(1).max(300),
            description: z.string().max(50_000).optional(),
            criteria: z.array(z.string().max(500)).max(50).optional(),
            assignees: Assignees.optional(),
            priority: Priority.optional(),
            dueDate: DueDate.optional(),
            labels: z.array(z.string().max(40)).max(20).optional(),
            projectId: ProjectId.optional(),
            sprintId: SprintId.optional(),
            fields: FieldChoices.optional(),
            githubUrl: GithubUrl.optional(),
            pullRequestUrl: z.string().max(500).optional(),
            parentIssueId: z.uuid().nullable().optional(),
            attachmentIds: z
              .array(z.uuid())
              .max(10)
              .optional()
              .openapi({ description: "Drive files uploaded from the new-issue box (linked to the issue)." }),
            audience: AudienceChoice.optional().openapi({
              description:
                "Who sees it. A sub-issue follows its parent, and a task in a project shared from GitHub its people. Left out: the whole workspace.",
            }),
            githubRepository: GithubRepository.optional(),
          }),
        ),
      },
      responses: { 201: json(Issue, "Created"), ...errors },
    }),
    async (c) => {
      await requirePublicTaskLinks(deps, c.req.valid("param").orgId, c.get("user").id, c.req.valid("json"));
      const created = await createIssue(
        issues,
        person(c.get("user").id),
        c.req.valid("param").orgId,
        c.req.valid("json"),
      );
      return c.json(created, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/issues/{issueId}",
      tags,
      security,
      summary: "Change an issue (each change goes to its activity)",
      request: {
        params: IssueParams,
        body: body(
          z.object({
            title: z.string().min(1).max(300).optional(),
            description: z.string().max(50_000).optional(),
            status: Status.optional(),
            columnId: z
              .uuid()
              .optional()
              .openapi({ description: "Move to a board column; the issue takes that column's stage." }),
            boardRank: z.number().optional().openapi({ description: "Its order inside the column (lowest first)." }),
            priority: Priority.optional(),
            assignees: Assignees.optional().openapi({
              description: "The whole new list, in order: whoever is left out leaves the task.",
            }),
            dueDate: DueDate.optional(),
            labels: z.array(z.string().max(40)).max(20).optional(),
            projectId: ProjectId.optional(),
            sprintId: SprintId.optional(),
            fields: FieldChoices.optional(),
            parentIssueId: z.uuid().nullable().optional().openapi({
              description:
                "The task it becomes a sub-task of (`null`: none): one of its project that the same people see, never one of its own sub-tasks.",
            }),
            githubRepository: GithubRepository.optional(),
            githubUrl: GithubUrl.optional(),
            pullRequestUrl: z.string().max(500).optional(),
            mergePolicy: z.enum(["manual", "any", "all"]).optional(),
            onlyIfUnlinked: z.literal(true).optional(),
            afterIssueId: z.uuid().nullable().optional().openapi({
              description:
                "The task this one waits on: its first agent starts on its own when that one is done or its PR merges. Null takes the order off.",
            }),
            criteria: z
              .array(z.object({ id: z.string().optional(), text: z.string().max(500) }))
              .max(50)
              .optional()
              .openapi({
                description:
                  "The whole list of acceptance criteria, in order: an `id` keeps that criterion (and its check), one without is new, one left out is removed.",
              }),
            removeFiles: z
              .array(z.uuid())
              .max(50)
              .optional()
              .openapi({ description: "Files to take off the issue's attachments; they stay in the Drive." }),
          }),
        ),
      },
      responses: { 200: json(Issue), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      await requirePublicTaskLinks(deps, orgId, c.get("user").id, c.req.valid("json"));
      return c.json(await updateIssue(issues, person(c.get("user").id), orgId, issueId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/issues/{issueId}",
      tags,
      security,
      summary: "Delete a task for good (who created it, an administrator; on an agent's task, whoever may assign work)",
      description:
        "Its steps and its conversation go with it, and what an agent is doing on it stops. The audit log keeps who deleted it and its title; its number isn't given again.",
      request: { params: IssueParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      await deleteIssue(
        { db, pubsub: adapters.pubsub, hub: deps.extras?.sandbox?.machines?.hub ?? null, mail: adapters.mail },
        c.get("user").id,
        orgId,
        issueId,
      );
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issue-columns",
      tags,
      security,
      summary: "The board's columns, each in a fixed stage",
      request: { params: OrgParams },
      responses: { 200: json(Columns), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ columns: await listIssueColumns(db, c.get("user").id, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-columns",
      tags,
      security,
      summary: "Add a column to a stage (after `afterId` when it is in the same stage, else at the stage's end)",
      request: {
        params: OrgParams,
        body: body(
          z.object({ name: z.string().min(1).max(40), stage: Status, afterId: z.uuid().nullable().optional() }),
        ),
      },
      responses: { 201: json(Columns, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ columns: await createIssueColumn(issues, c.get("user").id, orgId, c.req.valid("json")) }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/issue-columns/{columnId}",
      tags,
      security,
      summary: "Rename a column, or move it inside its stage (`index`)",
      request: {
        params: ColumnParams,
        body: body(z.object({ name: z.string().min(1).max(40).optional(), index: z.number().int().min(0).optional() })),
      },
      responses: { 200: json(Columns), ...errors },
    }),
    async (c) => {
      const { orgId, columnId } = c.req.valid("param");
      const columns = await updateIssueColumn(issues, c.get("user").id, orgId, columnId, c.req.valid("json"));
      return c.json({ columns }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/issue-columns/{columnId}",
      tags,
      security,
      summary: "Delete a column; its issues go to `moveTo` (a stage keeps at least one column)",
      request: { params: ColumnParams, query: z.object({ moveTo: z.uuid() }) },
      responses: { 200: json(Columns), ...errors },
    }),
    async (c) => {
      const { orgId, columnId } = c.req.valid("param");
      const { moveTo } = c.req.valid("query");
      return c.json({ columns: await deleteIssueColumn(issues, c.get("user").id, orgId, columnId, moveTo) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issue-projects",
      tags,
      security,
      summary: "The tasks' projects by name, archived ones last, with your open tasks in each",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            projects: z.array(Project),
            unfiled: z.number().int().openapi({ description: "Open tasks you see that have no project." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await listIssueProjects(db, c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issue-projects",
      tags,
      security,
      summary: "Create a project (whoever may create tasks)",
      description: "`issue_project.name_taken`: another project has that name, whatever its capitals.",
      request: {
        params: OrgParams,
        body: body(z.object({ name: z.string().min(1).max(PROJECT_NAME_MAX), color: ProjectColor.optional() })),
      },
      responses: { 201: json(Project, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createIssueProject(issues, c.get("user").id, orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/issue-projects/{projectId}",
      tags,
      security,
      summary: "Rename, recolour, archive or bring back a project",
      request: {
        params: ProjectParams,
        body: body(
          z.object({
            name: z.string().min(1).max(PROJECT_NAME_MAX).optional(),
            color: ProjectColor.optional(),
            archived: z.boolean().optional(),
          }),
        ),
      },
      responses: { 200: json(ProjectRef), ...errors },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param");
      const project = await updateIssueProject(issues, c.get("user").id, orgId, projectId, c.req.valid("json"));
      return c.json(project, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/issue-projects/{projectId}",
      tags,
      security,
      summary: "Delete a project. Its tasks stay, with no project",
      request: { params: ProjectParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param");
      await deleteIssueProject(issues, c.get("user").id, orgId, projectId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issue-sprints",
      tags,
      security,
      summary: "The sprints and the fields of each project that has them",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            projects: z.array(
              z.object({
                projectId: z.uuid(),
                github: z
                  .object({ url: z.string().nullable() })
                  .nullable()
                  .openapi({ description: "They are a GitHub project's iterations: only changed there, at `url`." }),
                unplannedColumns: z
                  .array(z.string())
                  .openapi({ description: "The board columns whose new tasks start in no sprint." }),
                sprints: z.array(SprintRef),
                fields: z.array(
                  z.object({
                    id: z.uuid(),
                    kind: z.enum(["priority", "select", "labels"]),
                    name: z.string(),
                    options: z.array(FieldOption),
                  }),
                ),
                columnColors: z
                  .array(z.object({ columnId: z.string(), color: z.string() }))
                  .openapi({ description: "The color each board column has in the GitHub project." }),
              }),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => c.json({ projects: await listIssueSprints(db, c.get("user").id, c.req.valid("param").orgId) }, 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/issue-projects/{projectId}/sprints",
      tags,
      security,
      summary: "Set a project's own sprints, the whole list",
      description:
        "An `id` keeps that sprint and its tasks, one without is new, one left out goes and its tasks stay with none. `issue_sprint.overlap`: one starts before another ends. `issue_sprint.github`: the project's sprints are GitHub's.",
      request: {
        params: ProjectParams,
        body: body(
          z.object({
            sprints: z
              .array(
                z.object({
                  id: z.uuid().optional(),
                  name: z.string().min(1).max(SPRINT_NAME_MAX),
                  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
                  days: z.number().int().min(1).max(SPRINT_DAYS_MAX),
                }),
              )
              .max(SPRINTS_MAX),
          }),
        ),
      },
      responses: { 200: json(z.object({ sprints: z.array(SprintRef) })), ...errors },
    }),
    async (c) => {
      const { orgId, projectId } = c.req.valid("param");
      const { sprints } = c.req.valid("json");
      return c.json({ sprints: await saveIssueSprints(issues, c.get("user").id, orgId, projectId, sprints) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/issues/{issueId}/criteria/{criterionId}",
      tags,
      security,
      summary: "Check or uncheck an acceptance criterion",
      request: {
        params: IssueParams.extend({ criterionId: z.string() }),
        body: body(z.object({ done: z.boolean() })),
      },
      responses: { 200: json(Issue), ...errors },
    }),
    async (c) => {
      const { orgId, issueId, criterionId } = c.req.valid("param");
      const issue = await setCriterion(
        issues,
        person(c.get("user").id),
        orgId,
        issueId,
        criterionId,
        c.req.valid("json").done,
      );
      return c.json(issue, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issues/{issueId}/share",
      tags,
      security,
      summary: "Show a card to the whole workspace (Mostrar para todos)",
      description: "`PUT …/audience` with `everyone`, for apps from before it.",
      request: { params: IssueParams },
      responses: { 200: json(Issue), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      const everyone = { mode: "everyone" as const };
      return c.json(await setIssueAudience(issues, person(c.get("user").id), orgId, issueId, everyone), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/issues/{issueId}/audience",
      tags,
      security,
      summary: "Change who sees a task",
      description:
        "Anyone who sees the task. Limited, its sub-issues go with it; to everyone, they stay as they are. Whoever changes it stays in the list unless they're an administrator, and so does a person assigned to it. `issue.audience_empty`: nobody chosen.",
      request: { params: IssueParams, body: body(AudienceChoice) },
      responses: { 200: json(Issue), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      const audience = c.req.valid("json");
      return c.json(await setIssueAudience(issues, person(c.get("user").id), orgId, issueId, audience), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/issues/{issueId}/activity",
      tags,
      security,
      summary: "Comments and events, oldest first",
      request: { params: IssueParams },
      responses: { 200: json(z.object({ activity: z.array(Activity) })), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      return c.json({ activity: await listIssueActivity(db, person(c.get("user").id), orgId, issueId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issues/{issueId}/conversation",
      tags,
      security,
      summary: "Open the task's conversation (made on first use): its channel and thread root, for the chat's routes",
      request: { params: IssueParams },
      responses: { 200: json(ConversationRef), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      return c.json(await openTaskConversation(db, person(c.get("user").id), orgId, issueId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issues/{issueId}/comments",
      tags,
      security,
      summary: "Comment on an issue: a reply in its conversation, as the chat's send",
      request: {
        params: IssueParams,
        body: body(
          z.object({
            text: z.string().max(20_000),
            attachmentIds: z
              .array(z.uuid())
              .max(10)
              .optional()
              .openapi({ description: "Drive files uploaded from the comment box (also linked to the issue)." }),
          }),
        ),
      },
      responses: { 201: json(Activity, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      const { text, attachmentIds } = c.req.valid("json");
      const comment = await commentIssue(issues, person(c.get("user").id), orgId, issueId, text, { attachmentIds });
      return c.json(comment, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/issues/{issueId}/ask-agent",
      tags,
      security,
      summary:
        '"Ask Ada to implement": puts the agent first among the assignees and starts its work in the task\'s conversation',
      request: { params: IssueParams, body: body(z.object({ agentId: z.uuid() })) },
      responses: { 200: json(Issue), ...errors },
    }),
    async (c) => {
      const { orgId, issueId } = c.req.valid("param");
      const issue = await askAgentToImplement(issues, c.get("user").id, orgId, issueId, c.req.valid("json").agentId);
      deps.wakeWorkers?.();
      return c.json(issue, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/messages/{messageId}/issue",
      tags,
      security,
      summary: '"Transformar em issue": a message becomes an issue',
      request: {
        params: OrgParams.extend({ messageId: z.uuid() }),
        body: body(z.object({ title: z.string().max(300).optional() })),
      },
      responses: { 201: json(Issue, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await issueFromMessage(issues, c.get("user").id, orgId, messageId, c.req.valid("json")), 201);
    },
  );

  return app;
}
