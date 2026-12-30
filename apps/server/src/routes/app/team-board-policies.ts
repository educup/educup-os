import {
  getAgentTaskDelegation,
  listTeamBoardAgents,
  setAgentTaskDelegation,
  setTeamBoardAgent,
  TASK_ACTIONS,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Issues"];
const AgentParams = OrgParams.extend({ agentId: z.uuid() });
const ProjectParams = OrgParams.extend({ projectId: z.uuid() });
const Revision = z
  .string()
  .min(1)
  .max(128)
  .openapi({ description: "Opaque. A save sends the one it read; `version_conflict` (409) once anything changed." });
const Delegation = z.object({ enabled: z.boolean(), revision: Revision }).strict();
const Action = z.enum(TASK_ACTIONS);
const RepositoryId = z.string().min(1).max(256);

const BoardAgents = z.object({
  agents: z.array(
    z.object({
      agentId: z.uuid(),
      name: z.string(),
      enabled: z.boolean().openapi({ description: "Its own control is on. Off: it can do nothing on any project." }),
      revision: Revision,
      repositoryIds: z.array(RepositoryId),
      actions: z.array(Action),
    }),
  ),
  repositories: z
    .array(z.object({ id: RepositoryId, name: z.string(), private: z.boolean() }))
    .openapi({ description: "The connection's private repositories: no other can be chosen." }),
});

/** Which shared agents may change the tasks of a project shared from GitHub (`team-board-policies.ts`). */
export function teamBoardPolicyRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const agentPath = "/organizations/{orgId}/agents/{agentId}/task-delegation";
  const projectPath = "/organizations/{orgId}/issue-projects/{projectId}/github-team/agents";

  app.openapi(
    createRoute({
      method: "get",
      path: agentPath,
      tags,
      security,
      summary: "Whether an agent may change tasks shared from GitHub",
      description: "For administrators who manage agents. Off until one turns it on.",
      request: { params: AgentParams },
      responses: { 200: json(Delegation), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await getAgentTaskDelegation(db, c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: agentPath,
      tags,
      security,
      summary: "Let an agent change tasks shared from GitHub, or stop it",
      description:
        "For administrators who manage agents. Only an active workspace agent that answers someone besides its owner can be let. It grants nothing by itself: each project chooses repositories and actions. Turning it off ends every project's, and turning it on again brings none back.",
      request: { params: AgentParams, body: body(Delegation) },
      responses: { 200: json(Delegation), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await setAgentTaskDelegation(db, c.get("user").id, orgId, agentId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: projectPath,
      tags,
      security,
      summary: "What each shared agent may change on a project shared from GitHub",
      description: "For administrators who manage agents and connections.",
      request: { params: ProjectParams },
      responses: { 200: json(BoardAgents), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, projectId } = c.req.valid("param");
      return c.json(await listTeamBoardAgents(db, c.get("user").id, orgId, projectId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: projectPath,
      tags,
      security,
      summary: "Choose what an agent may change on a project shared from GitHub",
      description:
        "For administrators who manage agents and connections. Replaces the agent's repositories and actions; both empty takes everything away, with the sync paused too. No action deletes a task. Disconnecting the project ends every agent's.",
      request: {
        params: ProjectParams,
        body: body(
          z
            .object({
              agentId: z.uuid(),
              revision: Revision,
              repositoryIds: z.array(RepositoryId).max(1000),
              actions: z.array(Action).max(TASK_ACTIONS.length),
            })
            .strict(),
        ),
      },
      responses: { 200: json(BoardAgents), ...errors },
    }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const { orgId, projectId } = c.req.valid("param");
      return c.json(await setTeamBoardAgent(db, c.get("user").id, orgId, projectId, c.req.valid("json")), 200);
    },
  );
  return app;
}
