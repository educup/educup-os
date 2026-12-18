import { ForbiddenError, requirePermission, ValidationError } from "@agenteschat/engine";
import type { AppDeps } from "./context";

// Local task fields may be read by workspace administrators. An installation token or a
// viewer's private grant is never proof that the destination may see this reference.
export async function requirePublicTaskLinks(
  deps: AppDeps,
  orgId: string,
  userId: string,
  input: { githubUrl?: string | null; pullRequestUrl?: string },
) {
  if (!input.githubUrl && !input.pullRequestUrl) return;
  await requirePermission(deps.db, userId, orgId, "post");
  for (const raw of [input.githubUrl, input.pullRequestUrl]) {
    if (!raw?.trim()) continue;
    const match =
      /^https:\/\/(?:www\.)?github\.com\/([-\w]+)\/([-\w.]+)\/(issues|pull)\/([1-9]\d*)\/?(?:#[\w-]+)?$/.exec(
        raw.trim(),
      );
    if (!match || match[2] === "." || match[2] === "..") throw new ValidationError("Invalid GitHub task link");
    const [, owner, repo, kind, number] = match;
    const endpoint = kind === "pull" ? "pulls" : "issues";
    const allowed = await deps.adapters.rateLimiter.consume("github-task-link:" + userId, {
      limit: 60,
      windowMs: 60_000,
    });
    if (!allowed.allowed) throw new ForbiddenError();
    const response = await (deps.extras?.http ?? fetch)(
      `https://api.github.com/repos/${owner}/${repo}/${endpoint}/${number}`,
      {
        method: "HEAD",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { "User-Agent": "agenteschat", Accept: "application/vnd.github+json" },
      },
    ).catch(() => null);
    if (response?.status !== 200)
      throw new ForbiddenError("Only publicly accessible GitHub links can be attached to a task");
  }
}
