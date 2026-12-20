import type { KeyWrapper } from "@agenteschat/adapters";
import { and, type Database, eq, gt, isNull, lt, rowsOf, schema, sql } from "@agenteschat/db";
import type { PrivateWrite } from "@agenteschat/live/github";
import { githubRef } from "@agenteschat/live/github";
import { openSecret, randomToken, sealSecret, sha256 } from "../crypto";
import { can, getMembership, requireChangePermission, requirePermission } from "../organizations";
import { readRefusal } from "../standing";
import { boundInstallations, type GitHubHttp } from "./github-app";
import { type GitHubAppInstallDeps, githubUserCredentials, githubUserOf } from "./github-app-installs";
import type { GitHubAppAccess } from "./github-call";
import { matchesPrivateChange, privateMutation, type Result } from "./github-private-changes";
import { projectQueries } from "./github-project-read-queries";
import { privateProjectDetails, privateProjectView, projectPageQuery } from "./github-projects";
import { type Identity, projectBinding } from "./github-projects-api";
import { publicGitHubReads, sharedGitHubRead } from "./github-resources";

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
    privateSyncEnabled: workspace?.privateSyncEnabled ?? true,
    privateAgentsEnabled: workspace?.privateAgentsEnabled ?? false,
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
    privateSyncEnabled?: boolean | undefined;
    privateAgentsEnabled?: boolean | undefined;
    mode?: "auto" | "compact" | "off" | undefined;
  },
) {
  const { mode, enabled, privateEnabled, privateSyncEnabled, privateAgentsEnabled } = patch;
  const admin =
    enabled !== undefined ||
    privateEnabled !== undefined ||
    privateSyncEnabled !== undefined ||
    privateAgentsEnabled !== undefined;
  await requireChangePermission(db, userId, orgId, admin ? "manage_connectors" : "read");
  await db.transaction(async (tx) => {
    if (admin) {
      const changes = {
        ...(enabled !== undefined ? { enabled } : {}),
        ...(privateEnabled !== undefined ? { privateEnabled } : {}),
        ...(privateSyncEnabled !== undefined ? { privateSyncEnabled } : {}),
        ...(privateAgentsEnabled !== undefined ? { privateAgentsEnabled } : {}),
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
export async function beginGitHubPreview(db: Database, orgId: string, userId: string, persistent = false) {
  await requirePermission(db, userId, orgId, "read");
  const row = await linked(db, userId);
  if (!row || !(await githubCardPreferences(db, orgId, userId)).privateEnabled) return null;
  const nonce = (persistent ? "renew." : "") + randomToken(32);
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
  const credentials = await githubUserCredentials(deps, app, { code });
  const token = credentials.access_token;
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
    expiresAt: nonce.startsWith("renew.") ? grantEnd(credentials) : new Date(Date.now() + 3600000),
  };
  const sealed = await sealSecret(wrapper, nonce.startsWith("renew.") ? pack(credentials) : token, aad(grant));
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
type ReaderHttp = GitHubHttp & { clientSecret?: string | undefined; webUrl?: string };
type Credentials = Awaited<ReturnType<typeof githubUserCredentials>>;
function grantEnd(c: Credentials) {
  const seconds = (c.refresh_token && c.refresh_token_expires_in) || c.expires_in;
  return seconds ? new Date(Date.now() + seconds * 1000) : new Date("9999-01-01T00:00:00Z");
}
function pack(c: Credentials) {
  return JSON.stringify({
    access: c.access_token,
    refresh: c.refresh_token,
    until: c.expires_in ? Date.now() + 1000 * c.expires_in : null,
  });
}
// Legacy grants contain just a token and retain their original one-hour deadline.
async function accessToken(db: Database, wrapper: KeyWrapper, http: ReaderHttp, g: Grant) {
  const unpack = async (row: Grant) => {
    const plain = await openSecret([wrapper], row.sealed, aad(row));
    return plain.startsWith("{")
      ? (JSON.parse(plain) as { access: string; refresh?: string; until: number | null })
      : { access: plain, until: null, refresh: undefined };
  };
  const due = (c: Awaited<ReturnType<typeof unpack>>) => c.refresh && c.until && c.until <= Date.now() + 60000;
  const saved = await unpack(g);
  if (!due(saved)) return saved.access;
  const clientSecret = http.clientSecret;
  if (!clientSecret) return null;
  // GitHub rotates the refresh token. Serialize exchanges across server processes without resurrecting a revoked grant.
  return db.transaction(async (tx) => {
    const where = and(reader(g.orgId, g.userId), eq(grants.version, g.version), gt(grants.expiresAt, new Date()));
    const [locked] = await tx.select().from(grants).where(where).for("update");
    if (!locked) return null;
    const c = await unpack(locked);
    if (!due(c) || !c.refresh) return c.access;
    const next = await githubUserCredentials(
      { http },
      { clientId: g.app, clientSecret },
      { grant_type: "refresh_token", refresh_token: c.refresh },
    ).catch((e: unknown) => {
      if (e instanceof Error && e.message.endsWith("bad_refresh_token")) return null;
      throw e;
    });
    if (!next) {
      await tx.delete(grants).where(where);
      return null;
    }
    const expiresAt = grantEnd(next);
    const sealed = await sealSecret(wrapper, pack(next), aad({ ...locked, expiresAt }));
    await tx.update(grants).set({ sealed, expiresAt }).where(where);
    return next.access_token;
  });
}
async function githubReader(
  db: Database,
  wrapper: KeyWrapper,
  http: ReaderHttp,
  clientId: string,
  orgId: string,
  userId: string,
  matches: (i: Awaited<ReturnType<typeof boundInstallations>>[number]) => boolean,
) {
  const grant = await current(db, orgId, userId, clientId);
  if (!grant) return null;
  const binding = (await boundInstallations(db, orgId)).find((i) => matches(i));
  if (!binding) return null;
  return openReader(db, wrapper, http, grant, binding, matches);
}
type Installation = Awaited<ReturnType<typeof boundInstallations>>[number];
async function openReader(
  db: Database,
  wrapper: KeyWrapper,
  http: ReaderHttp,
  grant: Grant,
  binding: Installation,
  matches: (i: Installation) => boolean,
) {
  const { orgId, userId, app: clientId } = grant;
  const active = async () => (await current(db, orgId, userId, clientId))?.version === grant.version;
  const token = await accessToken(db, wrapper, http, grant);
  if (!token) return null;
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
      await db
        .delete(grants)
        .where(and(reader(orgId, userId), eq(grants.version, grant.version), eq(grants.sealed, grant.sealed)));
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
  http: ReaderHttp,
  clientId: string,
  orgId: string,
  userId: string,
  url: string,
) {
  const ref = githubRef(url);
  if (!ref || !(await githubCardsEnabled(db, orgId, userId, true))) return null;
  const grant = await current(db, orgId, userId, clientId);
  if (!grant) return null;
  const matches = (i: Installation) => i.accountLogin.toLowerCase() === ref.repository.split("/")[0];
  const binding = (await boundInstallations(db, orgId)).find(matches);
  if (!binding) return null;
  const key = JSON.stringify(["private", http.apiUrl, clientId, userId, grant.version, binding.installationId, url]);
  return sharedGitHubRead(db, orgId, key, async () => {
    const credential = await openReader(db, wrapper, http, grant, binding, matches);
    if (!credential) return null;
    const { token, read, active } = credential;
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
  });
}

// A personal token can access several installations. Project permission alone
// never authorizes another installation's issues. Never cache these responses.
export function privateProjectReader(
  db: Database,
  wrapper: KeyWrapper,
  http: ReaderHttp,
  clientId: string,
  orgId: string,
  userId: string,
  installation: string,
) {
  let version: string | undefined;
  return async function request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    if (
      query !== projectQueries.PrivateDetails &&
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
    if (!auth || (version && version !== auth.grant.version)) throw Error("project.denied");
    version = auth.grant.version;
    const selected = new Set<string>();
    const needsRepos =
      query === projectQueries.PrivateDetails ||
      query === projectPageQuery ||
      query === projectQueries.PrivateRepositories;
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
    if (
      query === projectQueries.PrivateDetails &&
      (typeof variables.repositoryId !== "string" || !selected.has(variables.repositoryId))
    )
      throw Error("project.denied");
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
    if (query === projectQueries.PrivateDetails) {
      const result = response.data as {
        item?: { content?: { repository?: { id: string } } };
        repository?: { id: string };
      };
      if (
        result.item?.content?.repository?.id !== variables.repositoryId ||
        result.repository?.id !== variables.repositoryId
      )
        throw Error("project.denied");
    }
    if (query === projectQueries.PrivateRepositories) {
      const result = response.data as { nodes?: ({ id: string } | null)[] };
      if (!Array.isArray(result.nodes)) throw Error("project.denied");
      result.nodes = result.nodes.filter((repo) => repo && selected.has(repo.id));
    }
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
  issueState?: "OPEN" | "CLOSED";
  number: number;
  remoteProject: string;
  cursor?: string;
  issueId: string;
  url: string;
  expectedTitle: string;
  title: string;
  confirm: true;
};
const fields = "id title url state viewerCanUpdate locked repository { visibility isArchived nameWithOwner }";
const checkTitle = `query PrivateTitle($id:ID!) { node(id:$id){ ... on Issue { ${fields} } } }`;
const editTitle = `mutation EditPrivateTitle($id:ID!, $title:String!) {
  updateIssue(input:{id:$id,title:$title}) { issue { ${fields} } }
}`;
const editState = `mutation EditPrivateState($input:UpdateIssueInput!){updateIssue(input:$input){issue{${fields}}}}`;
type PrivateIssue = {
  state?: "OPEN" | "CLOSED";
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
    (!input.issueState && title === input.expectedTitle) ||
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
    if (input.issueState && issue.state === input.issueState) return { updated: true as const };
    const mutation = input.issueState
      ? { query: editState, variables: { input: { id: issueId, state: input.issueState } } }
      : { query: editTitle, variables: { id: issueId, title } };
    const result = (await auth.read("/graphql", JSON.stringify(mutation)).catch(() => null)) as {
      errors?: unknown[];
      data?: { updateIssue?: { issue?: PrivateIssue } };
    } | null;
    const updated = result?.data?.updateIssue?.issue;
    if (!(await auth.active())) throw Error("project.denied");
    if (input.issueState) {
      if (!updated || result?.errors?.length || !sameTarget(updated) || updated.state !== input.issueState)
        throw Error("project.unconfirmed");
      return { updated: true as const };
    }
    if (!updated || result?.errors?.length || !sameTarget(updated) || updated.title !== title) {
      const reread = privateProjectReader(scoped, wrapper, access.http, clientId, orgId, actorId, installation);
      const refreshed = await privateProjectView(scoped, access, reread, input);
      if (access.app()?.clientId !== clientId || !(await auth.active())) throw Error("project.denied");
      if (!refreshed.items.some((i) => i.editable && i.id === issueId && i.url === input.url && i.title === title))
        throw Error("project.unconfirmed");
    }
    return { updated: true as const };
  });
}

type Destination = { repositoryId: string; repository: string; issueId?: string; url?: string };
const destinationQuery = `query WriteDestination($owner:String!,$number:Int!,$repo:ID!,$issue:ID!, $existing:Boolean!){
 organization(login:$owner){projectV2(number:$number){id public}}
 repository:node(id:$repo){...on Repository{id nameWithOwner visibility isArchived hasIssuesEnabled}}
 issue:node(id:$issue) @include(if:$existing){...on Issue{id url locked viewerCanUpdate repository{id}}}
}`;
type DestinationResponse = {
  errors?: unknown[];
  data?: {
    organization?: { projectV2?: { id: string; public: boolean } };
    repository?: {
      id: string;
      nameWithOwner: string;
      visibility: string;
      isArchived: boolean;
      hasIssuesEnabled: boolean;
    };
    issue?: { id: string; url: string; locked: boolean; viewerCanUpdate: boolean; repository: { id: string } };
  };
};
async function checkDestination(
  db: Database,
  auth: NonNullable<Awaited<ReturnType<typeof githubReader>>>,
  input: Identity & PrivateWrite & { projectId: string },
  dest: Destination,
) {
  const variables = {
    owner: auth.binding.accountLogin,
    number: input.number,
    repo: dest.repositoryId,
    issue: dest.issueId ?? dest.repositoryId,
    existing: !!dest.issueId,
  };
  const result = (await auth.read(
    "/graphql",
    JSON.stringify({ query: destinationQuery, variables }),
  )) as DestinationResponse | null;
  const project = result?.data?.organization?.projectV2,
    repo = result?.data?.repository,
    issue = result?.data?.issue;
  if (
    result?.errors?.length ||
    project?.id !== input.remoteProject ||
    project.public !== false ||
    repo?.id !== dest.repositoryId ||
    repo.nameWithOwner !== dest.repository ||
    repo.visibility !== "PRIVATE" ||
    repo.isArchived !== false ||
    repo.hasIssuesEnabled !== true ||
    (dest.issueId &&
      (issue?.id !== dest.issueId ||
        issue.url !== dest.url ||
        issue.repository.id !== dest.repositoryId ||
        issue.locked !== false ||
        issue.viewerCanUpdate !== true))
  )
    throw Error("project.denied");
  const projects = schema.issueProjects;
  const [local] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.orgId, input.orgId), eq(projects.id, input.projectId), isNull(projects.archivedAt)));
  if (!local || !(await auth.active())) throw Error("project.denied");
  await projectBinding(db, input);
}

// Record delivery before contacting GitHub. No private text, URLs, grant or issue ID
// goes to the worker; a lost response must never cause a second create/comment.
export async function writePrivateProject(
  db: Database,
  access: GitHubAppAccess,
  wrapper: KeyWrapper,
  input: Identity & PrivateWrite & { projectId: string },
) {
  const { orgId, actorId, installation, remoteProject, change } = input;
  const operationId = input.operationId.toLowerCase();
  const clientId = access.app()?.clientId;
  if (!clientId || input.confirm !== true || !operationId) throw Error("project.denied");
  await requireChangePermission(db, actorId, orgId, "post");
  const auth = await githubReader(
    db,
    wrapper,
    access.http,
    clientId,
    orgId,
    actorId,
    (i) => String(i.installationId) === installation && i.accountType === "Organization",
  );
  if (!auth) throw Error("project.denied");

  const events = schema.projectSyncEvents;
  const delivery = sha256(JSON.stringify(["private", actorId, operationId]));
  const resourceId = sha256(
    JSON.stringify([
      operationId,
      auth.grant.account,
      input.number,
      remoteProject,
      "issueId" in input ? [input.issueId, input.url] : null,
      change,
    ]),
  );
  const key = { orgId, provider: "github", connectionId: installation, delivery };
  const where = and(
    eq(events.orgId, orgId),
    eq(events.provider, key.provider),
    eq(events.connectionId, installation),
    eq(events.delivery, delivery),
  );
  const reserve = async () => {
    if (!(await auth.active())) throw Error("project.denied");
    const [row] = await db
      .insert(events)
      .values({ ...key, resourceId, actorId, origin: "private", checkpoint: "private-sending", attempts: 1 })
      .onConflictDoNothing()
      .returning({ id: events.delivery });
    if (row) return true;
    const [old] = await db.select().from(events).where(where);
    if (old?.resourceId !== resourceId || old.checkpoint !== "private-sent") throw Error("project.unconfirmed");
    return false;
  };
  const first = await reserve();
  return db.transaction(async (tx) => {
    const scoped = tx as Database;
    const read = privateProjectReader(scoped, wrapper, access.http, clientId, orgId, actorId, installation);
    const lockKey = "issueId" in input ? "private-title:" + input.issueId : "private-create:" + remoteProject;
    const [lock] = rowsOf<{ ok: boolean }>(
      await tx.execute(sql`select pg_try_advisory_xact_lock(hashtextextended(${lockKey},0)) as ok`),
    );
    if (!lock?.ok) throw Error("project.stale");
    const verifyGrant = async () => {
      if (
        access.app()?.clientId !== clientId ||
        (await current(scoped, orgId, actorId, clientId))?.version !== auth.grant.version
      )
        throw Error("project.denied");
    };
    const send = async (dest: Destination, query: string, args: object) => {
      await projectBinding(scoped, input);
      const fresh = await githubReader(
        scoped,
        wrapper,
        access.http,
        clientId,
        orgId,
        actorId,
        (i) => String(i.installationId) === installation && i.accountType === "Organization",
      );
      if (
        access.app()?.clientId !== clientId ||
        !fresh ||
        fresh.grant.version !== auth.grant.version ||
        !(await fresh.active())
      )
        throw Error("project.denied");
      await checkDestination(scoped, fresh, input, dest);
      const response = (await fresh
        .read("/graphql", JSON.stringify({ query, variables: { input: { ...args, clientMutationId: delivery } } }))
        .catch(() => null)) as { data?: Result; errors?: unknown[] } | null;
      if (!(await fresh.active())) throw Error("project.denied");
      return response?.errors?.length ? undefined : response?.data;
    };
    if ("issueId" in input) {
      const detail = await privateProjectDetails(scoped, access, read, input);
      if (!first) return { updated: true as const };
      const mutation = privateMutation(remoteProject, detail, input.change);
      const data = await send(detail, mutation.query, mutation.input);
      if (!data || !mutation.verify(data)) {
        if (input.change.kind === "comment") throw Error("project.unconfirmed");
        // Never resubmit a mutation on a timeout. Reuse the grant-bound reader and
        // the installation checks, including the original project page and URL.
        const current = await privateProjectDetails(scoped, access, read, input);
        await verifyGrant();
        if (!matchesPrivateChange(current, detail, input.change)) throw Error("project.unconfirmed");
      }
    } else {
      const { repositoryId, repository, title, body } = input.change;
      const page = await privateProjectView(scoped, access, read, input);
      if (
        !page.destinations?.some((r) => r.id === repositoryId && r.name === repository) ||
        !title.trim() ||
        title !== title.trim() ||
        title.length > 256 ||
        body.length > 65536
      )
        throw Error("project.denied");
      if (!first) return { updated: true as const };
      const created = await send(
        { repository, repositoryId },
        "mutation CreatePrivateIssue($input:CreateIssueInput!){createIssue(input:$input){issue{id url repository{id visibility}}}}",
        { repositoryId, title, body },
      );
      const issue = created?.createIssue?.issue;
      if (
        !issue?.id ||
        issue.repository.id !== repositoryId ||
        issue.repository.visibility !== "PRIVATE" ||
        !issue.url.startsWith("https://github.com/" + repository + "/issues/")
      )
        throw Error("project.unconfirmed");
      const current = await privateProjectView(scoped, access, read, input);
      if (!current.destinations?.some((r) => r.id === repositoryId && r.name === repository))
        throw Error("project.unconfirmed");
      const attached = await send(
        { repository, repositoryId, issueId: issue.id, url: issue.url },
        "mutation AttachPrivateIssue($input:AddProjectV2ItemByIdInput!){addProjectV2ItemById(input:$input){item{project{id public} content{... on Issue{id}}}}}",
        { projectId: remoteProject, contentId: issue.id },
      );
      const item = attached?.addProjectV2ItemById?.item;
      if (item?.project.id !== remoteProject || item.project.public !== false || item.content?.id !== issue.id) {
        // Only reconcile attachment when creation returned the immutable issue ID.
        const refreshed = await privateProjectView(scoped, access, read, input);
        await verifyGrant();
        if (!refreshed.items.some((i) => i.id === issue.id && i.url === issue.url && i.repository === repository))
          throw Error("project.unconfirmed");
      }
    }
    await tx.update(events).set({ checkpoint: "private-sent" }).where(where);
    return { updated: true as const };
  });
}
