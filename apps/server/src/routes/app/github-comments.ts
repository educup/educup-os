import { githubIssueComments, publishGitHubIssueComment } from "@agenteschat/engine";
import { z } from "@hono/zod-openapi";
import { apiError } from "../../http/errors";
import { githubAccess } from "../github-app";
import { type AppDeps, type createAppRouter, OrgParams } from "./context";

const target = OrgParams.extend({ issueId: z.uuid() });
const input = z
  .object({ url: z.string().max(2048), body: z.string().trim().min(1).max(8000), requestId: z.uuid() })
  .strict();
const path = "/organizations/:orgId/issues/:issueId/github-comments";
export function registerGitHubComments(app: ReturnType<typeof createAppRouter>, deps: AppDeps) {
  const github = githubAccess(deps);
  const access = { app: () => github.app, http: github.http };
  app.get(path, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const ids = target.safeParse(c.req.param());
    if (!ids.success) return apiError(c, 400, "invalid_request", "Invalid task");
    const actorId = c.get("user").id;
    if (
      !(await deps.adapters.rateLimiter.consume(`github-comments:${actorId}`, { limit: 30, windowMs: 60000 })).allowed
    )
      return apiError(c, 429, "rate_limited", "Slow down");
    const { orgId, issueId: taskId } = ids.data;
    return c.json(
      await githubIssueComments(deps.db, access, { orgId, taskId, actorId }).catch(() => ({ url: null, comments: [] })),
    );
  });
  app.post(path, async (c) => {
    c.header("Cache-Control", "private, no-store");
    const ids = target.safeParse(c.req.param());
    const draft = input.safeParse(await c.req.json().catch(() => null));
    if (!ids.success || !draft.success) return apiError(c, 400, "invalid_request", "Invalid external comment");
    const actorId = c.get("user").id;
    if (
      !(await deps.adapters.rateLimiter.consume(`post-github-comment:${actorId}`, { limit: 5, windowMs: 60000 }))
        .allowed
    )
      return apiError(c, 429, "rate_limited", "Slow down");
    const { orgId, issueId: taskId } = ids.data;
    try {
      return c.json(await publishGitHubIssueComment(deps.db, access, { orgId, taskId, actorId, ...draft.data }));
    } catch {
      return apiError(
        c,
        409,
        "github_comment.unconfirmed",
        "Cannot confirm publication. Check GitHub before trying again.",
      );
    }
  });
}
