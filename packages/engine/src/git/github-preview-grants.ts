import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, eq, gt, lt, rowsOf, schema, sql } from "@agenteschat/db";
import { githubRef } from "@agenteschat/live/github";
import { openSecret, randomToken, sealSecret, sha256 } from "../crypto";
import { can, getMembership, requireChangePermission, requirePermission } from "../organizations";
import { readRefusal } from "../standing";
import { boundInstallations, type GitHubHttp } from "./github-app";
import { type GitHubAppInstallDeps, githubAppUserToken, githubUserOf } from "./github-app-installs";
import type { GitHubAppAccess } from "./github-call";
import { projectQueries } from "./github-project-read-queries";
import { privateProjectView, projectPageQuery } from "./github-projects";
import { type Identity, projectBinding } from "./github-projects-api";
import { publicGitHubReads } from "./github-resources";

const {
  githubPreviewGrants: grants,
  githubPreviewSettings: settings,
  githubPreviewPreferences: preferences,
  oauthStates,
} = schema;
const connector = "github_preview";
type Grant = typeof grants.$inferSelect;
const aad = (g: Omit<Grant, "sealed">) =>
  JSON.stringify(["github-preview", g.orgId, g.userId, g.identity, g.account, g.app, g.version, g.expiresAt]);
const reader = (org: string, user: string) => and(eq(grants.orgId, org), eq(grants.userId, user));
const pending = (org: string, user: string) =>
  and(eq(oauthStates.connector, connector), eq(oauthStates.orgId, org), eq(oauthStates.userId, user));
async function linked(db: Database, userId: string) {
  const { accounts } = schema;
  return (
    await db
      .select({ id: accounts.id, account: accounts.accountId, at: accounts.updatedAt })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "github")))
      .limit(1)
  )[0];
}
export async function githubCardPreferences(db: Database, orgId: string, userId: string) {
  const [workspace] = await db.select().from(settings).where(eq(settings.orgId, orgId));
  const [person] = await db
    .select()
    .from(preferences)
    .where(and(eq(preferences.orgId, orgId), eq(preferences.userId, userId)));
  return {
    enabled: workspace?.enabled ?? true,
    privateEnabled: workspace?.privateEnabled ?? true,
    mode: person?.mode ?? "auto",
  };
}
export async function githubCardsEnabled(db: Database, orgId: string, userId: string, privateCard = false) {
  const opts = await githubCardPreferences(db, orgId, userId);
  return opts.enabled && opts.mode !== "off" && (!privateCard || opts.privateEnabled);
}
async function eligibleReader(db: Database, orgId: string, userId: string) {
  const membership = await getMembership(db, userId, orgId, { fresh: true });
  return membership && !readRefusal(membership.standing) && can(membership, "read");
}
async function current(db: Database, orgId: string, userId: string, app: string) {
  const [g] = await db
    .select()
    .from(grants)
    .where(and(reader(orgId, userId), eq(grants.app, app), gt(grants.expiresAt, new Date())));
  if (!g) return;
  const row = await linked(db, userId);
  if (
    row?.account !== g.account ||
    JSON.stringify([row.id, row.at]) !== g.identity ||
    !(await eligibleReader(db, orgId, userId)) ||
    !(await githubCardPreferences(db, orgId, userId)).privateEnabled
  )
    return;
  return g;
}
export async function githubPreviewStatus(db: Database, orgId: string, userId: string, app: string | undefined) {
  await requirePermission(db, userId, orgId, "read");
  const grant = app ? await current(db, orgId, userId, app) : undefined;
  return {
    ...(await githubCardPreferences(db, orgId, userId)),
    linked: !!(await linked(db, userId)),
    expiresAt: grant?.expiresAt.toISOString() ?? null,
  };
}
export async function changeGitHubPreviews(
  db: Database,
  orgId: string,
  userId: string,
  patch: {
    enabled?: boolean | undefined;
    privateEnabled?: boolean | undefined;
    mode?: "auto" | "compact" | "off" | undefined;
  },
) {
  const { mode, enabled, privateEnabled } = patch;
  const admin = enabled !== undefined || privateEnabled !== undefined;
  await requireChangePermission(db, userId, orgId, admin ? "manage_connectors" : "read");
  await db.transaction(async (tx) => {
    if (admin) {
      const changes = {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(privateEnabled !== undefined ? { privateEnabled } : {}),
      };
      await tx
        .insert(settings)
        .values({ orgId, ...changes })
        .onConflictDoUpdate({ target: settings.orgId, set: changes });
      if (privateEnabled === false) {
        await tx.delete(oauthStates).where(and(eq(oauthStates.orgId, orgId), eq(oauthStates.connector, connector)));
        await tx.delete(grants).where(eq(grants.orgId, orgId));
      }
    }
    if (mode) {
      await tx
        .insert(preferences)
        .values({ orgId, userId, mode })
        .onConflictDoUpdate({ target: [preferences.orgId, preferences.userId], set: { mode } });
    }
  });
}
export async function revokeGitHubPreview(db: Database, orgId: string, userId: string) {
  await db.transaction(async (tx) => {
    await tx.delete(oauthStates).where(pending(orgId, userId));
    await tx.delete(grants).where(reader(orgId, userId));
  });
}
export async function clearGitHubPreviews(db: Database, userId: string) {
  await db.transaction(async (tx) => {
    await tx.delete(oauthStates).where(and(eq(oauthStates.userId, userId), eq(oauthStates.connector, connector)));
    await tx.delete(grants).where(eq(grants.userId, userId));
  });
}
export async function beginGitHubPreview(db: Database, orgId: string, userId: string) {
  await requirePermission(db, userId, orgId, "read");
  const row = await linked(db, userId);
  if (!row || !(await githubCardPreferences(db, orgId, userId)).privateEnabled) return null;
  const nonce = randomToken(32);
  await db.transaction(async (tx) => {
    await tx.delete(oauthStates).where(pending(orgId, userId));
    await tx.insert(oauthStates).values({
      connector,
      userId,
      orgId,
      personal: true,
      stateHash: sha256(nonce),
      resource: JSON.stringify([row.id, row.at]),
      expiresAt: new Date(Date.now() + 600000),
    });
  });
  return nonce;
}
export async function authorizeGitHubPreview(
  deps: { db: Database; wrapper: KeyWrapper } & Pick<GitHubAppInstallDeps, "http">,
  app: { clientId: string; clientSecret: string },
  orgId: string,
  userId: string,
  code: string,
  nonce: string,
) {
  const { db, wrapper } = deps;
  const row = await linked(db, userId);
  if (
    !row ||
    !(await eligibleReader(db, orgId, userId)) ||
    !(await githubCardPreferences(db, orgId, userId)).privateEnabled
  )
    return false;
  await requireChangePermission(db, userId, orgId, "read");
  const identity = JSON.stringify([row.id, row.at]);
  const valid = () =>
    and(
      pending(orgId, userId),
      eq(oauthStates.resource, identity),
      eq(oauthStates.stateHash, sha256(nonce)),
      gt(oauthStates.expiresAt, new Date()),
    );
  const [attempt] = await db.select({ id: oauthStates.id }).from(oauthStates).where(valid());
  if (!attempt) return false;
  const token = await githubAppUserToken(deps, app, code);
  const person = await githubUserOf(deps, token);
  if (String(person.id) !== row.account) return false;
  const grant = {
    orgId,
    userId,
    identity,
    accountId: row.id,
    account: row.account,
    app: app.clientId,
    version: crypto.randomUUID(),
    expiresAt: new Date(Date.now() + 3600000),
  };
  const sealed = await sealSecret(wrapper, token, aad(grant));
  return db.transaction(async (tx) => {
    const [consumed] = await tx.delete(oauthStates).where(valid()).returning({ id: oauthStates.id });
    if (!consumed) return false;
    await tx.delete(grants).where(lt(grants.expiresAt, new Date()));
    const values = { ...grant, sealed };
    await tx
      .insert(grants)
      .values(values)
      .onConflictDoUpdate({ target: [grants.orgId, grants.userId], set: values });
    return true;
  });
}
async function githubReader(
  db: Database,
  wrapper: KeyWrapper,
  http: GitHubHttp,
  clientId: string,
  orgId: string,
  userId: string,
  matches: (i: Awaited<ReturnType<typeof boundInstallations>>[number]) => boolean,
) {
  const grant = await current(db, orgId, userId, clientId);
  if (!grant) return null;
  const active = async () => (await current(db, orgId, userId, clientId))?.version === grant.version;
  const binding = (await boundInstallations(db, orgId)).find((i) => matches(i));
  if (!binding) return null;
  const token = await openSecret([wrapper], grant.sealed, aad(grant));
  const read = async (path: string, body?: string) => {
    const res = await http.fetch(http.apiUrl + path, {
      ...(body ? { method: "POST", body } : {}),
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "user-agent": "agenteschat",
      },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401)
      await db.delete(grants).where(and(reader(orgId, userId), eq(grants.version, grant.version)));
    return res.ok ? res.json() : null;
  };
  const viewer = (await read("/user")) as { id?: number } | null;
  if (String(viewer?.id) !== grant.account) return null;
  return {
    grant,
    token,
    read,
    binding,
    active: async () =>
      (await active()) &&
      (await boundInstallations(db, orgId)).some((i) => i.installationId === binding.installationId && matches(i)),
  };
}
export async function privateGitHubPreview(
  db: Database,
  wrapper: KeyWrapper,
  http: GitHubHttp,
  clientId: string,
  orgId: string,
  userId: string,
  url: string,
) {
  const ref = githubRef(url);
  if (!ref || !(await githubCardsEnabled(db, orgId, userId, true))) return null;
  const credential = await githubReader(
    db,
    wrapper,
    http,
    clientId,
    orgId,
    userId,
    (i) => i.accountLogin.toLowerCase() === ref.repository.split("/")[0],
  );
  if (!credential) return null;
  const { grant, token, read, binding, active } = credential;
  let allowed = false;
  for (let page = 1; page <= 5; page++) {
    const data = (await read(
      "/user/installations/" + binding.installationId + "/repositories?per_page=100&page=" + page,
    )) as { repositories?: { full_name: string; private: boolean }[] } | null;
    if (!Array.isArray(data?.repositories)) return null;
    if (data.repositories.some((r) => r.private && r.full_name.toLowerCase() === ref.repository)) {
      allowed = true;
      break;
    }
    if (data.repositories.length < 100) break;
  }
  if (!allowed || !(await active())) return null;
  const result = await publicGitHubReads(http, token)(
    { orgId, connection: String(binding.installationId), viewer: userId, grantVersion: grant.version },
    url,
  );
  return result && (await active()) && (await githubCardsEnabled(db, orgId, userId, true)) ? result : null;
}

// A personal token can access several installations. Project permission alone
// never authorizes another installation's issues. Never cache these responses.
export function privateProjectReader(
  db: Database,
  wrapper: KeyWrapper,
  http: GitHubHttp,
  clientId: string,
  orgId: string,
  userId: string,
  installation: string,
) {
  return async function request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    if (
      query !== projectQueries.Projects &&
      query !== projectQueries.PrivateRepositories &&
      query !== projectPageQuery &&
      query !== projectQueries.Fields
    )
      throw Error("project.denied");
    const auth = await githubReader(
      db,
      wrapper,
      http,
      clientId,
      orgId,
      userId,
      (i) => String(i.installationId) === installation && i.accountType === "Organization",
    );
    if (!auth) throw Error("project.denied");
    const selected = new Set<string>();
    const needsRepos = query === projectPageQuery || query === projectQueries.PrivateRepositories;
    for (let page = 1; page <= 10; page++) {
      const data = (await auth.read(`/user/installations/${installation}/repositories?per_page=100&page=${page}`)) as {
        repositories?: { node_id: string; owner: { login: string } }[];
      } | null;
      if (!Array.isArray(data?.repositories)) throw Error("project.denied");
      for (const repo of data.repositories)
        if (repo.node_id && repo.owner?.login?.toLowerCase() === auth.binding.accountLogin.toLowerCase())
          selected.add(repo.node_id);
      if (!needsRepos || data.repositories.length < 100) break;
      if (page === 10) throw Error("project.cursor");
    }
    const args = { ...variables, owner: auth.binding.accountLogin };
    if (query === projectPageQuery)
      Object.assign(args, { description: false, people: false, drafts: false, labels: false });
    if (query === projectQueries.PrivateRepositories) {
      const ids = variables.ids;
      if (!Array.isArray(ids) || ids.length > 100) throw Error("project.denied");
      Object.assign(args, { ids: ids.filter((id) => selected.has(id)) });
    }
    if (!(await auth.active())) throw Error("project.denied");
    const response = (await auth.read("/graphql", JSON.stringify({ query, variables: args }))) as {
      errors?: unknown[];
      data?: T;
    } | null;
    if (!response?.data || response.errors?.length || !(await auth.active())) throw Error("project.denied");
    if (query === projectPageQuery) {
      const page = response.data as {
        organization?: {
          projectV2?: {
            items?: { nodes?: { content?: { __typename?: string; repository?: { id: string } } | null }[] };
          };
        };
      };
      const nodes = page.organization?.projectV2?.items?.nodes;
      if (!Array.isArray(nodes)) throw Error("project.denied");
      for (const item of nodes) {
        if (item?.content?.__typename === "Issue" && !selected.has(item.content.repository?.id ?? ""))
          item.content = null;
      }
    }
    return response.data;
  };
}

// An interactive, title-only command. Never enqueue it or fall back to an installation
// token. A reader grant on its own authorizes no change, even to the author's own issue.
type PrivateEdit = Identity & {
  number: number;
  remoteProject: string;
  cursor?: string;
  issueId: string;
  url: string;
  expectedTitle: string;
  title: string;
  confirm: true;
};
const fields = "id title url viewerCanUpdate locked repository { visibility isArchived nameWithOwner }";
const checkTitle = `query PrivateTitle($id:ID!) { node(id:$id){ ... on Issue { ${fields} } } }`;
const editTitle = `mutation EditPrivateTitle($id:ID!, $title:String!) {
  updateIssue(input:{id:$id,title:$title}) { issue { ${fields} } }
}`;
type PrivateIssue = {
  id: string;
  title: string;
  url: string;
  viewerCanUpdate: boolean;
  locked: boolean;
  repository: { visibility: string; isArchived: boolean; nameWithOwner: string };
};

export async function updatePrivateProjectTitle(
  db: Database,
  access: GitHubAppAccess,
  wrapper: KeyWrapper,
  input: PrivateEdit,
) {
  const { orgId, actorId, installation, title, issueId } = input;
  const clientId = access.app()?.clientId;
  if (
    !clientId ||
    input.confirm !== true ||
    !title ||
    title !== title.trim() ||
    title.length > 256 ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) ||
    title === input.expectedTitle ||
    !input.number ||
    !input.remoteProject
  )
    throw Error("project.denied");
  await requireChangePermission(db, actorId, orgId, "post");
  const grant = await current(db, orgId, actorId, clientId);
  if (!grant) throw Error("project.denied");
  const read = privateProjectReader(db, wrapper, access.http, clientId, orgId, actorId, installation);
  const page = await privateProjectView(db, access, read, input);
  const item = page.items.find((i) => i.id === issueId && i.url === input.url);
  if (!item?.editable) throw Error("project.denied");
  if (item.title !== input.expectedTitle) throw Error("project.stale");
  const sameTarget = (issue?: PrivateIssue) =>
    issue?.id === issueId &&
    issue.url === input.url &&
    issue.viewerCanUpdate === true &&
    issue.locked === false &&
    issue.repository?.visibility === "PRIVATE" &&
    issue.repository.isArchived === false &&
    issue.repository.nameWithOwner === item.repository;

  // Serialize the final compare and write across replicas. GitHub updateIssue has
  // no expected-title parameter, so an independent external edit can still race it.
  return db.transaction(async (tx) => {
    const key = `private-title:${issueId}`;
    const [lock] = rowsOf<{ ok: boolean }>(
      await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as ok`),
    );
    if (!lock?.ok) throw Error("project.stale");
    const scoped = tx as Database;
    const auth = await githubReader(
      scoped,
      wrapper,
      access.http,
      clientId,
      orgId,
      actorId,
      (i) => String(i.installationId) === installation && i.accountType === "Organization",
    );
    if (!auth || auth.grant.version !== grant.version) throw Error("project.denied");
    const fresh = (await auth.read("/graphql", JSON.stringify({ query: checkTitle, variables: { id: issueId } }))) as {
      errors?: unknown[];
      data?: { node?: PrivateIssue };
    } | null;
    const issue = fresh?.data?.node;
    if (!issue || fresh?.errors?.length || !sameTarget(issue)) throw Error("project.denied");
    if (issue.title !== input.expectedTitle) throw Error("project.stale");
    await projectBinding(scoped, input);
    if (access.app()?.clientId !== clientId || !(await auth.active())) throw Error("project.denied");
    const result = (await auth
      .read("/graphql", JSON.stringify({ query: editTitle, variables: { id: issueId, title } }))
      .catch(() => null)) as { errors?: unknown[]; data?: { updateIssue?: { issue?: PrivateIssue } } } | null;
    const updated = result?.data?.updateIssue?.issue;
    if (!updated || result?.errors?.length || !sameTarget(updated) || updated.title !== title || !(await auth.active()))
      throw Error("project.unconfirmed");
    return { updated: true as const };
  });
}
