import type { Database } from "@agenteschat/db";
import { can, getMembership } from "../organizations";
import { closedRefusal } from "../standing";
import { type AppPermissions, boundInstallations, installationProjectGrants, installationToken } from "./github-app";
import type { GitHubAppAccess } from "./github-call";
import { projectQueries } from "./github-project-read-queries";

export const installationManager = Symbol("installation manager");
export interface Identity {
  [installationManager]?: { actorId: string; verify: (db: Database) => Promise<void> };
  orgId: string;
  actorId: string;
  installation: string;
}
export async function projectBinding(db: Database, ctx: Identity) {
  const delegated = ctx[installationManager];
  if (delegated) await delegated.verify(db);
  const actor = await getMembership(db, delegated?.actorId ?? ctx.actorId, ctx.orgId, { fresh: true });
  if (!actor || closedRefusal(actor.standing) || !can(actor, "manage_connectors") || !can(actor, "post"))
    throw Error("project.denied");
  const binding = (await boundInstallations(db, ctx.orgId)).find(
    (b) => String(b.installationId) === ctx.installation && b.accountType === "Organization",
  );
  if (!binding) throw Error("project.denied");
  return binding;
}

export function projectApi(db: Database, access: GitHubAppAccess, ctx: Identity) {
  return async function request<T>(
    query: string,
    variables: Record<string, unknown>,
    permissions: AppPermissions = { organization_projects: "read", issues: "read" },
  ) {
    const binding = await projectBinding(db, ctx);
    const app = access.app();
    if (!app) throw Error("project.denied");
    const token = await installationToken(
      app,
      access.http,
      { db, orgId: ctx.orgId },
      binding.installationId,
      permissions,
    );
    if (!token) throw Error("project.denied");
    const response = await access.http.fetch(new URL("/graphql", access.http.apiUrl), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "user-agent": "agenteschat" },
      body: JSON.stringify({ query, variables: { ...variables, owner: binding.accountLogin } }),
    });
    if (!response.ok) throw projectFailure(response);
    const result = (await response.json()) as { errors?: unknown[]; data?: T };
    if (result.errors?.length || !result.data) throw Error("project.unconfirmed");
    await projectBinding(db, ctx);
    return result.data;
  };
}

type Node = { id: string; name: string; dataType: string; options?: { id: string; name: string }[] };
type Connection<T> = { nodes: (T | null)[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Remote = { id: string; public: boolean; title: string; number: number };
type Repo = {
  node_id: string;
  full_name: string;
  visibility: string;
  archived: boolean;
  has_issues: boolean;
  owner: { login: string };
};

/** Public visibility alone does not imply the workspace installed this App on a repository. */
export async function projectRepositories(db: Database, access: GitHubAppAccess, ctx: Identity, privateView = false) {
  const binding = await projectBinding(db, ctx);
  const app = access.app();
  if (!app) throw Error("project.denied");
  const token = await installationToken(app, access.http, { db, orgId: ctx.orgId }, binding.installationId, {
    issues: "read",
  });
  if (!token) throw Error("project.denied");
  const repositories: { id: string; name: string; private?: boolean }[] = [];
  for (let page = 1; page <= 10; page++) {
    const response = await access.http.fetch(
      new URL(`/installation/repositories?per_page=100&page=${page}`, access.http.apiUrl),
      {
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: {
          authorization: `Bearer ${token}`,
          "user-agent": "agenteschat",
          accept: "application/vnd.github+json",
        },
      },
    );
    if (!response.ok) throw projectFailure(response);
    const data = (await response.json()) as { repositories: Repo[]; total_count: number };
    for (const r of data.repositories) {
      if (
        r?.node_id &&
        (r.visibility === "public" || (privateView && r.visibility === "private")) &&
        r.has_issues &&
        !r.archived &&
        r.owner.login.toLowerCase() === binding.accountLogin.toLowerCase()
      )
        repositories.push({
          id: r.node_id,
          name: r.full_name,
          ...(privateView ? { private: r.visibility === "private" } : {}),
        });
    }
    if (data.repositories.length < 100 || page * 100 >= data.total_count) {
      await projectBinding(db, ctx);
      return repositories;
    }
  }
  throw Error("project.cursor");
}

export async function discoverGitHubProjects(
  db: Database,
  access: GitHubAppAccess,
  ctx: Identity & { number?: number; cursor?: string },
) {
  const call = projectApi(db, access, ctx);
  const binding = await projectBinding(db, ctx);
  const app = access.app();
  if (!app) throw Error("project.denied");
  const grants = await installationProjectGrants(app, access.http, binding.installationId);
  const labelsByRepository: Record<string, { id: string; name: string }[]> = {};
  if (grants.issues === "none" || grants.organization_projects === "none")
    return { projects: [], repositories: [], fields: [], labelsByRepository, grants };
  const data = await call<{ organization: { projectsV2: Connection<Remote> } }>(projectQueries.Projects, {
    cursor: ctx.cursor ?? null,
  });
  const projects = data.organization.projectsV2.nodes.flatMap((p) =>
    p?.public ? [{ id: p.id, title: p.title, number: p.number }] : [],
  );
  const page = data.organization.projectsV2.pageInfo;
  const fields: Array<Node & { options: { id: string; name: string }[] }> = [];
  const repositories: { id: string; name: string }[] = [];
  if (ctx.number) {
    const result = await call<{ organization: { projectV2: Remote & { fields: Connection<Node> } } }>(
      projectQueries.Fields,
      { number: ctx.number },
    );
    const project = result.organization.projectV2;
    if (!project?.public) throw Error("project.denied");
    for (const field of project.fields.nodes) if (field?.id) fields.push({ ...field, options: field.options ?? [] });
    repositories.push(...(await projectRepositories(db, access, ctx)));
  }
  for (let i = 0; i < repositories.length; i += 50) {
    const ids = repositories.slice(i, i + 50).map((r) => r.id);
    const data = await call<{ nodes: Array<{ id: string; labels: Connection<{ id: string; name: string }> } | null> }>(
      "query Labels($ids:[ID!]!){nodes(ids:$ids){... on Repository{id labels(first:100){nodes{id name}pageInfo{hasNextPage endCursor}}}}}",
      { ids },
    );
    for (const repo of data.nodes)
      if (repo?.id && ids.includes(repo.id))
        labelsByRepository[repo.id] = repo.labels.nodes.flatMap((l) => (l ? [l] : []));
  }
  return {
    projects,
    repositories,
    fields,
    labelsByRepository,
    grants,
    ...(page.hasNextPage && page.endCursor ? { next: page.endCursor } : {}),
  };
}

export function projectFailure(response: Response) {
  const retry = Number(response.headers.get("retry-after"));
  const reset =
    response.headers.get("x-ratelimit-remaining") === "0" ? Number(response.headers.get("x-ratelimit-reset")) : 0;
  const retryAfterMs = Math.min(
    24 * 60 * 60000,
    Math.max(0, Number.isFinite(retry) ? retry * 1000 : 0, Number.isFinite(reset) ? reset * 1000 - Date.now() : 0),
  );
  return Object.assign(Error("project.unavailable"), { retryAfterMs });
}
