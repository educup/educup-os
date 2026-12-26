import { and, type Database, eq, inArray, schema } from "@agenteschat/db";
import type { PrivateDetails, ProjectScope } from "@agenteschat/live/github";
import type { TitleProvider } from "../project-reconcile";
import type { ProjectContext } from "../project-sync";
import { type Fields, type ProjectMappings, selects, validOption } from "../project-sync-fields";
import { installationToken } from "./github-app";
import type { GitHubAppAccess } from "./github-call";
import { projectQueries } from "./github-project-read-queries";
import { prepareRelations } from "./github-project-relations";
import { matchesScope, type ScopeIssue } from "./github-project-scope";
import { type Identity, projectApi, projectBinding, projectRepositories } from "./github-projects-api";

export { discoverGitHubProjects } from "./github-projects-api";
export { publishProjectTask } from "./github-projects-publish";

const query = `query PublicProject($owner:String!,$number:Int!,$cursor:String,$description:Boolean!,$mapped:Boolean!,$labels:Boolean!,$people:Boolean!,$drafts:Boolean!,$parents:Boolean=false,$scopeLabels:Boolean=false,$size:Int=25){
 organization(login:$owner){
 projectV2(number:$number){
 id public fields(first:100) @include(if:$mapped){nodes{... on ProjectV2Field{id dataType} ... on ProjectV2SingleSelectField{id name options{id name}}}}
 items(first:$size,after:$cursor){
 pageInfo{hasNextPage endCursor}
 nodes{id content{__typename ... on DraftIssue @include(if:$drafts){id title body @include(if:$description)} ... on Issue{id title url state createdAt viewerCanUpdate locked body @include(if:$description) repository{id visibility nameWithOwner labels(first:100) @include(if:$labels){nodes{id}}}
 scopeLabels:labels(first:100) @include(if:$scopeLabels){nodes{name} pageInfo{hasNextPage}}
 labels(first:100) @include(if:$labels){nodes{id} pageInfo{hasNextPage}}
 parent @include(if:$parents){id repository{id visibility}}
 assignees(first:100) @include(if:$people){nodes{id databaseId login} pageInfo{hasNextPage}}
 }}
 fieldValues(first:100) @include(if:$mapped){pageInfo{hasNextPage} nodes{__typename
 ... on ProjectV2ItemFieldSingleSelectValue {optionId name field{...on ProjectV2FieldCommon{id name}}}
 ... on ProjectV2ItemFieldDateValue {date field{...on ProjectV2FieldCommon{id}}}
 ... on ProjectV2ItemFieldIterationValue {iterationId title startDate duration field{...on ProjectV2FieldCommon{id}}}
 }}
 }
 }
 }
 }
}`;

interface ProjectPage {
  id: string;
  public: boolean;
  fields?: {
    nodes: Array<{ id?: string; dataType?: string; name?: string; options?: { id: string; name: string }[] } | null>;
  };
  items: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<{
      id: string;
      content?: {
        __typename?: string;
        id?: string;
        title?: string;
        viewerCanUpdate?: boolean;
        createdAt?: string;
        scopeLabels?: { nodes: { name: string }[]; pageInfo: { hasNextPage: boolean } };
        state?: string;
        locked?: boolean;
        body?: string;
        url?: string;
        repository?: { id: string; visibility: string; nameWithOwner?: string; labels?: { nodes: { id: string }[] } };
        labels?: { nodes: { id: string }[]; pageInfo: { hasNextPage: boolean } };
        parent?: { id: string; repository: { id: string; visibility: string } } | null;
        assignees?: {
          nodes: { id?: string; databaseId: number | null; login: string }[];
          pageInfo?: { hasNextPage: boolean };
        };
      } | null;
      fieldValues?: {
        nodes: Array<{
          __typename?: string;
          field?: { id: string; name?: string };
          name?: string;
          date?: string;
          optionId?: string;
          title?: string;
          startDate?: string;
          duration?: number;
          iterationId?: string;
        } | null>;
        pageInfo: { hasNextPage: boolean };
      };
    }>;
  };
}

function scopeIssue(row: ProjectPage["items"]["nodes"][number]): ScopeIssue {
  const issue = row.content;
  if (!issue?.id || issue.scopeLabels?.pageInfo.hasNextPage || row.fieldValues?.pageInfo.hasNextPage)
    throw Error("project.incomplete");
  const values = row.fieldValues?.nodes ?? [];
  return {
    id: issue.id,
    state: issue.state,
    createdAt: issue.createdAt,
    status: values.find((v) => v?.field?.name === "Status")?.name,
    labels: issue.scopeLabels?.nodes.map((l) => l.name),
    sprints: values.flatMap((v) =>
      v?.iterationId ? [{ title: v.title ?? "", startDate: v.startDate ?? "", duration: v.duration ?? 0 }] : [],
    ),
  };
}

/** Only a complete value list and a verified DATE field can establish an empty date. */
export function publicProjectPage(
  page: ProjectPage,
  expectedId: string,
  destinations: ReadonlySet<string>,
  m: ProjectMappings = {},
) {
  if (page.public !== true || page.id !== expectedId) throw new Error("project.denied");
  const { nodes, pageInfo } = page.items;
  if (pageInfo.hasNextPage && !pageInfo.endCursor) throw new Error("project.cursor");
  const date = m.dueDate;
  const knownDate =
    date && date.direction !== "off" && page.fields?.nodes.some((f) => f?.id === date.id && f.dataType === "DATE");
  const items = nodes.flatMap(({ id: itemId, content, fieldValues }) => {
    if (!content?.id || !content.title) return [];
    const draft = m.includeDrafts && content.__typename === "DraftIssue";
    if (!draft && (content.repository?.visibility !== "PUBLIC" || !destinations.has(content.repository.id))) return [];
    const fields: Fields = { title: content.title, itemId, destination: content.repository?.id ?? null };
    if (
      (m.parent === "inbound" || m.parent === "both") &&
      content.parent?.repository?.visibility === "PUBLIC" &&
      destinations.has(content.parent.repository.id)
    ) {
      fields.parent = content.parent.id;
      fields.parentDestination = content.parent.repository.id;
    }
    // Omitted, private or outside the selected repositories means unknown. Only an explicit null may detach.
    if (!draft && m.parent === "both" && content.parent === null) fields.parent = null;
    if (
      !draft &&
      (m.parent === "both" || m.assignees === "both") &&
      content.viewerCanUpdate === true &&
      content.locked === false
    )
      fields.canEditRelations = "true";
    if (draft) fields.draft = "true";
    if (!draft && m.publishIssueState && (content.state === "OPEN" || content.state === "CLOSED"))
      fields.issueState = content.state;
    if ((m.assignees === "inbound" || m.assignees === "both") && content.assignees) {
      if (
        content.assignees.pageInfo?.hasNextPage === false &&
        content.assignees.nodes.every((user) => user?.databaseId)
      )
        fields.peopleComplete = "true";
      fields.assigneeIds = JSON.stringify(
        content.assignees.nodes.flatMap((user) => (user?.databaseId ? [String(user.databaseId)] : [])).sort(),
      );
      if (m.assignees === "both")
        fields.assigneeNodes = JSON.stringify(
          content.assignees.nodes.flatMap((user) =>
            user?.databaseId && user.id ? [[String(user.databaseId), user.id]] : [],
          ),
        );
      fields.assignees = JSON.stringify(content.assignees.nodes.flatMap((user) => (user?.login ? [user.login] : [])));
    }
    if (
      content.repository &&
      m.labels &&
      m.labels.direction !== "off" &&
      content.labels &&
      !content.labels.pageInfo.hasNextPage
    ) {
      const available = new Set(content.repository.labels?.nodes.map((l) => l?.id));
      const applied = new Set(content.labels.nodes.map((l) => l?.id));
      for (const [label, id] of Object.entries(m.labels.byRepository[content.repository.id] ?? {})) {
        if (available.has(id)) fields[`label:${label}`] = applied.has(id) ? "1" : "0";
        else fields.unmapped = "true";
      }
    }
    if (content.url) fields.url = content.url;
    if (m.description && m.description !== "off" && typeof content.body === "string") fields.description = content.body;
    if (
      knownDate &&
      fieldValues?.pageInfo.hasNextPage === false &&
      fieldValues.nodes.every((v) =>
        v?.field?.id ? v.field.id !== date.id : v?.__typename && v.__typename !== "ProjectV2ItemFieldDateValue",
      )
    )
      fields.dueDate = null;
    for (const value of fieldValues?.nodes ?? []) {
      const id = value?.field?.id;
      if (!id || !value) continue;
      if (m.dueDate?.id === id && value.date && m.dueDate.direction !== "off" && (!page.fields || knownDate))
        fields.dueDate = value.date;
      if (m.iteration === id && value.iterationId && value.title) {
        fields.iteration = value.title;
        fields.iterationId = value.iterationId;
      }
      for (const key of selects) {
        const opt = m[key];
        if (opt?.id !== id || !value.optionId || opt.direction === "off") continue;
        const matches = Object.entries(opt.options).filter(
          ([local, remote]) => validOption(key, local) && remote === value.optionId,
        );
        const match = matches[0];
        if (matches.length === 1 && match) fields[key] = match[0];
        else fields.unmapped = "true";
      }
    }
    if (content.assignees?.pageInfo?.hasNextPage) fields.unmapped = "true";
    return [{ id: content.id, fields }];
  });
  return {
    items,
    excluded: nodes.length - items.length,
    ...(pageInfo.hasNextPage && pageInfo.endCursor ? { next: pageInfo.endCursor } : {}),
  };
}

export function githubProjects(
  db: Database,
  access: GitHubAppAccess,
  selection: {
    scope?: ProjectScope;
    count?: (issue: ScopeIssue, linked: boolean) => void;
    allowTitleWrites?: boolean;
    number: number;
    destinations: ReadonlySet<string>;
    active: (ctx: ProjectContext) => Promise<boolean>;
    mappings?: ProjectMappings;
  },
): TitleProvider {
  const m = selection.mappings ?? {};
  const identity = (ctx: ProjectContext) => ({ ...ctx, installation: ctx.connectionId });
  async function authorized(ctx: ProjectContext) {
    if (ctx.provider !== "github" || !(await selection.active(ctx))) return false;
    return !!(await projectBinding(db, identity(ctx)).catch(() => null));
  }
  return {
    id: "github",
    capabilities: { destination: true, drafts: true, webhooks: true, comments: selection.allowTitleWrites === true },
    async authorize(ctx, op) {
      if (!(await authorized(ctx))) return false;
      if (op === "read") return true;
      const app = access.app();
      return !!(
        selection.allowTitleWrites &&
        app &&
        (await installationToken(app, access.http, { db, orgId: ctx.orgId }, Number(ctx.connectionId), {
          issues: "write",
          organization_projects: "write",
        }))
      );
    },
    async setFields(ctx, change) {
      if (!selection.allowTitleWrites) throw Error("project.denied");
      const page = await this.items(ctx, change.cursor);
      const fresh = page.items.find((row) => row.id === change.resource);
      if (
        !fresh ||
        (fresh.fields.destination ?? "") !== change.destination ||
        fresh.fields.itemId !== change.itemId ||
        Object.keys(change.values).some((k) => fresh.fields[k] !== change.expected[k])
      )
        throw Error("project.stale");
      const call = projectApi(db, access, identity(ctx));
      const { title, description, issueState } = change.values;
      if (
        issueState !== undefined &&
        (!change.destination || !m.publishIssueState || (issueState !== "OPEN" && issueState !== "CLOSED"))
      )
        throw Error("project.denied");
      const writes = await prepareRelations(db, call, ctx, change, fresh.fields, m, selection.destinations, () =>
        authorized(ctx),
      );
      for (const write of writes) await write();
      if (!change.destination && (title || description !== undefined)) {
        if (!(await authorized(ctx)) || !m.includeDrafts || fresh.fields.draft !== "true")
          throw Error("project.denied");
        const data = await call<{
          updateProjectV2DraftIssue: { draftIssue: { id: string; title: string; body: string } };
        }>(
          "mutation UpdateDraft($input:UpdateProjectV2DraftIssueInput!){updateProjectV2DraftIssue(input:$input){draftIssue{id title body}}}",
          { input: { draftIssueId: change.resource, title, body: description, clientMutationId: change.delivery } },
          { organization_projects: "write" },
        );
        const saved = data.updateProjectV2DraftIssue?.draftIssue;
        if (
          saved?.id !== change.resource ||
          (title && title !== saved.title) ||
          (description !== undefined && description !== saved.body)
        )
          throw Error("project.unconfirmed");
      } else if (title || description !== undefined || issueState) {
        if (!(await authorized(ctx))) throw Error("project.denied");
        const result = await call<{
          updateIssue: { issue: { id: string; title: string; body: string; state: string } };
        }>(
          "mutation PublishIssue($input:UpdateIssueInput!){updateIssue(input:$input){issue{id title body state}}}",
          {
            input: {
              id: change.resource,
              title,
              body: description,
              state: issueState,
              clientMutationId: change.delivery,
            },
          },
          { issues: "write" },
        );
        const saved = result.updateIssue?.issue;
        if (
          (issueState && saved?.state !== issueState) ||
          saved?.id !== change.resource ||
          (title && title !== saved.title) ||
          (description !== undefined && description !== saved.body)
        )
          throw Error("project.unconfirmed");
      }
      for (const add of [true, false]) {
        const labelIds = Object.entries(change.values).flatMap(([key, val]) => {
          const id = m.labels?.byRepository[change.destination]?.[key.slice(6)];
          return key.startsWith("label:") && id && val === (add ? "1" : "0") ? [id] : [];
        });
        if (!labelIds.length) continue;
        if (!(await authorized(ctx))) throw Error("project.denied");
        const operation = add ? "addLabelsToLabelable" : "removeLabelsFromLabelable";
        const input = add ? "AddLabelsToLabelableInput" : "RemoveLabelsFromLabelableInput";
        const result = await call<{ saved: { labelable: { id: string } } }>(
          `mutation Label($input:${input}!){saved:${operation}(input:$input){labelable{... on Issue{id}}}}`,
          { input: { labelableId: change.resource, labelIds, clientMutationId: change.delivery } },
          { issues: "write" },
        );
        if (result.saved?.labelable?.id !== change.resource) throw Error("project.unconfirmed");
      }
      for (const key of ["dueDate", ...selects] as const) {
        const val = change.values[key],
          mapping = m[key];
        if (val === undefined || !mapping) continue;
        const input = {
          projectId: ctx.remoteProject,
          itemId: change.itemId,
          fieldId: mapping.id,
          clientMutationId: change.delivery,
        };
        if (!(await authorized(ctx))) throw Error("project.denied");
        if (key === "dueDate" && val === null) {
          const cleared = await call<{ clearProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(
            "mutation ClearDate($input:ClearProjectV2ItemFieldValueInput!){clearProjectV2ItemFieldValue(input:$input){projectV2Item{id}}}",
            { input },
            { organization_projects: "write" },
          );
          if (cleared.clearProjectV2ItemFieldValue?.projectV2Item?.id !== change.itemId)
            throw Error("project.unconfirmed");
          continue;
        }
        const value = key === "dueDate" ? { date: val } : { singleSelectOptionId: val && m[key]?.options[val] };
        if (!Object.values(value)[0]) throw Error("project.stale");
        const saved = await call<{ updateProjectV2ItemFieldValue: { projectV2Item: { id: string } } }>(
          "mutation SetField($input:UpdateProjectV2ItemFieldValueInput!){updateProjectV2ItemFieldValue(input:$input){projectV2Item{id}}}",
          { input: { ...input, value } },
          { organization_projects: "write" },
        );
        if (saved.updateProjectV2ItemFieldValue?.projectV2Item?.id !== change.itemId)
          throw Error("project.unconfirmed");
      }
    },
    async items(ctx, cursor) {
      if (!(await authorized(ctx))) throw Error("project.denied");
      const result = await projectApi(
        db,
        access,
        identity(ctx),
      )<{ organization?: { projectV2?: ProjectPage } }>(query, {
        number: selection.number,
        cursor: cursor ?? null,
        description: !!m.description && m.description !== "off",
        scopeLabels: !!selection.scope?.labels?.length,
        size: selection.count ? 100 : 25,
        mapped: !!(selection.scope || m.priority || m.status || m.column || m.dueDate || m.iteration),
        labels: !!m.labels && m.labels.direction !== "off",
        drafts: !!m.includeDrafts,
        people: m.assignees === "inbound" || m.assignees === "both",
        parents: m.parent === "inbound" || m.parent === "both",
      });
      const page = result.organization?.projectV2;
      if (!page || !(await authorized(ctx))) throw Error("project.denied");
      const allowed = await projectRepositories(db, access, identity(ctx));
      const selected = new Set(allowed.filter((r) => selection.destinations.has(r.id)).map((r) => r.id));
      if (!selected.size) throw Error("project.denied");
      const visible = publicProjectPage(page, ctx.remoteProject, selected, m);
      const filter = selection.scope;
      if (!filter) return visible;
      const table = schema.projectItemLinks;
      const prior = visible.items.length
        ? await db
            .select({ id: table.resourceId })
            .from(table)
            .where(
              and(
                eq(table.orgId, ctx.orgId),
                eq(table.provider, ctx.provider),
                eq(table.connectionId, ctx.connectionId),
                eq(table.remoteProject, ctx.remoteProject),
                inArray(
                  table.resourceId,
                  visible.items.map((i) => i.id),
                ),
              ),
            )
        : [];
      const linked = new Set(prior.map((r) => r.id));
      const byItem = new Map(page.items.nodes.map((n) => [n.id, n]));
      const items = visible.items.filter((i) => {
        const row = byItem.get(i.fields.itemId ?? "");
        if (!row || row.content?.__typename === "DraftIssue") return filter.kind === "all";
        const issue = scopeIssue(row);
        selection.count?.(issue, linked.has(i.id));
        return linked.has(i.id) || matchesScope(issue, filter, Date.now());
      });
      return { ...visible, items, excluded: page.items.nodes.length - items.length };
    },
  };
}

export { query as projectPageQuery };

type PersonalRead = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;
type PrivateView = {
  statuses?: { id: string; name: string }[];
  destinations?: { id: string; name: string }[];
  projects: { id: string; number: number; title: string }[];
  items: { id: string; title: string; repository: string; url: string; status: string | null; editable?: boolean }[];
  next?: string;
};

/**
 * Ephemeral by construction. Task administrators and the search index may access even restricted tasks,
 * so the only content returned here comes directly from the current viewer, after checking the installation.
 */
export async function privateProjectView(
  db: Database,
  access: GitHubAppAccess,
  read: PersonalRead,
  input: Identity & { number?: number; remoteProject?: string; cursor?: string },
): Promise<PrivateView> {
  return readPrivatePage(db, access, read, input);
}

export function scopedPrivatePage(
  db: Database,
  access: GitHubAppAccess,
  read: PersonalRead,
  input: Identity & { number: number; remoteProject: string; cursor?: string },
  filter: ProjectScope | undefined,
  visit: (issue: ScopeIssue, repository: string) => void,
) {
  return readPrivatePage(db, access, read, input, undefined, { filter, visit });
}

type PrivateTarget = { issueId: string; url: string; repositoryId: string; itemId: string; repository: string };

async function readPrivatePage(
  db: Database,
  access: GitHubAppAccess,
  read: PersonalRead,
  input: Identity & { number?: number; remoteProject?: string; cursor?: string },
  onPrivate?: (target: PrivateTarget) => void,
  scan?: { filter?: ProjectScope; visit: (issue: ScopeIssue, repository: string) => void },
): Promise<PrivateView> {
  const binding = await projectBinding(db, input);
  if (!!input.number !== !!input.remoteProject) throw Error("project.denied");
  const team = projectApi(db, access, input);
  const cursor = input.cursor ?? null;
  if (!input.number) {
    type Result = {
      organization: {
        projectsV2: {
          nodes: ({ id: string; number: number; public: boolean; title: string } | null)[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      };
    };
    const shared = await team<Result>(projectQueries.Projects, { cursor });
    const personal = await read<Result>(projectQueries.Projects, { cursor });
    const data = personal.organization.projectsV2;
    const projects: PrivateView["projects"] = [];
    const allowed = new Set(shared.organization.projectsV2.nodes.flatMap((p) => (p?.public === false ? [p.id] : [])));
    for (const p of data.nodes)
      if (p?.public === false && allowed.has(p.id)) projects.push({ id: p.id, title: p.title, number: p.number });
    return {
      projects,
      items: [],
      ...(data.pageInfo.hasNextPage && data.pageInfo.endCursor ? { next: data.pageInfo.endCursor } : {}),
    };
  }
  const args = {
    size: scan || onPrivate ? 100 : 25,
    scopeLabels: !!scan?.filter?.labels?.length,
    number: input.number,
    cursor,
    description: false,
    mapped: true,
    labels: false,
    people: false,
    drafts: false,
  };
  type Page = { organization: { projectV2: ProjectPage } };
  const teamPage = (await team<Page>(query, args)).organization?.projectV2;
  if (!teamPage || teamPage.id !== input.remoteProject || teamPage.public !== false) throw Error("project.denied");
  const user = (await read<Page>(query, args)).organization?.projectV2;
  if (!user || user.id !== input.remoteProject || user.public !== false) throw Error("project.denied");
  const installed = await projectRepositories(db, access, input, true);
  // A newly connected private repository may have no cards on the current page yet.
  const candidates = installed.filter(
    (r) => (!onPrivate && r.private) || user.items.nodes.some((n) => n?.content?.repository?.id === r.id),
  );
  const repositories = new Map<string, string>();
  const privateRepos = new Set<string>();
  for (let start = 0; start < candidates.length; start += 100) {
    const batch = new Map(candidates.slice(start, start + 100).map((r) => [r.id, r]));
    const personal = await read<{ nodes: (RepoRef | null)[] }>(projectQueries.PrivateRepositories, {
      ids: [...batch.keys()],
    });
    for (const repo of personal.nodes) {
      if (!repo) continue;
      const shared = batch.get(repo.id);
      if (
        !shared ||
        !repo.nameWithOwner.toLowerCase().startsWith(`${binding.accountLogin.toLowerCase()}/`) ||
        shared.name.toLowerCase() !== repo.nameWithOwner.toLowerCase()
      )
        continue;
      repositories.set(repo.id, repo.nameWithOwner);
      if (shared.private && repo.visibility === "PRIVATE") privateRepos.add(repo.id);
    }
  }
  const destinations = [...repositories].flatMap(([id, name]) => (privateRepos.has(id) ? [{ id, name }] : []));
  const items: PrivateView["items"] = [];
  for (const row of user.items.nodes) {
    const issue = row?.content,
      repo = issue?.repository;
    if (!repo || !issue?.title || !issue.id || issue.__typename !== "Issue" || !issue.url) continue;
    const repository = repositories.get(repo.id);
    if (
      !repository ||
      repo.nameWithOwner !== repository ||
      !issue.url.startsWith(`https://github.com/${repository}/issues/`)
    )
      continue;
    const shared = teamPage.items.nodes.find(
      (n) => n?.id === row.id && n.content?.id === issue.id && n.content?.repository?.id === repo.id,
    )?.content;
    if (!shared) continue;
    const status = row.fieldValues?.nodes.find((v) => v?.field?.name === "Status")?.name ?? null;
    const isPrivate =
      repo.visibility === "PRIVATE" &&
      privateRepos.has(repo.id) &&
      shared.repository?.visibility === "PRIVATE" &&
      shared.title === issue.title &&
      shared.url === issue.url;
    if (isPrivate)
      onPrivate?.({ issueId: issue.id, url: issue.url, repositoryId: repo.id, itemId: row.id, repository });
    if (scan && isPrivate) scan.visit(scopeIssue(row), repo.id);
    const editable = isPrivate && issue.viewerCanUpdate === true && issue.locked === false;
    items.push({
      id: issue.id,
      title: issue.title,
      url: issue.url,
      repository,
      status,
      ...(editable ? { editable: true } : {}),
    });
  }
  await projectBinding(db, input);
  if (user.items.pageInfo.hasNextPage && !user.items.pageInfo.endCursor) throw Error("project.cursor");
  const info = user.items.pageInfo;
  const statusField = user.fields?.nodes.find((f) => f?.name === "Status");
  const sharedStatus = teamPage.fields?.nodes.find((f) => f?.id === statusField?.id && f?.name === "Status");
  const statuses = statusField?.options?.filter((o) =>
    sharedStatus?.options?.some((x) => x.id === o.id && x.name === o.name),
  );
  return {
    projects: [],
    ...(statuses?.length ? { statuses } : {}),
    destinations,
    items,
    ...(info.hasNextPage && info.endCursor ? { next: info.endCursor } : {}),
  };
}

type Choice = { id: string; name: string };
type Person = { id: string; login: string };
type PrivateField = PrivateDetails["fields"][number];
type PrivateComment = PrivateDetails["comments"][number];
export type PrivateProjectDetails = PrivateDetails;

type DetailList<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean } };
type RepoRef = { id: string; nameWithOwner: string; visibility: string };
type FieldValue = { field?: { id: string }; optionId?: string; text?: string; date?: string; number?: number };
type DetailsResult = {
  organization: {
    projectV2: { id: string; public: boolean; fields: DetailList<Choice & { dataType: string; options?: Choice[] }> };
  };
  repository: RepoRef & { isArchived: boolean; labels: DetailList<Choice>; assignableUsers: DetailList<Person> };
  item: {
    id: string;
    isArchived: boolean;
    project: { id: string; public: boolean };
    fieldValues: DetailList<FieldValue>;
    content: {
      __typename: string;
      id: string;
      url: string;
      title: string;
      body: string;
      updatedAt: string;
      locked: boolean;
      viewerCanUpdate: boolean;
      repository: RepoRef;
      labels: DetailList<Choice>;
      assignees: DetailList<Person>;
      comments: {
        nodes: (Omit<PrivateComment, "author"> & { author: { login: string } | null })[];
        pageInfo: { hasPreviousPage: boolean };
      };
    };
  };
};

// Replacing a truncated selection could silently remove a label or assignee.
function completeList<T>(list: DetailList<T>): T[] {
  if (list?.pageInfo?.hasNextPage !== false || !Array.isArray(list.nodes) || list.nodes.some((n) => !n))
    throw Error("project.cursor");
  return list.nodes;
}

function detailFields(result: DetailsResult): PrivateField[] {
  const values = new Map(completeList(result.item.fieldValues).map((v) => [v.field?.id, v]));
  const fields: PrivateField[] = [];
  for (const { id, name, dataType: type, options = [] } of completeList(result.organization.projectV2.fields)) {
    if (type !== "SINGLE_SELECT" && type !== "DATE" && type !== "TEXT" && type !== "NUMBER") continue;
    const v = values.get(id);
    const value =
      type === "SINGLE_SELECT" ? v?.optionId : type === "NUMBER" ? v?.number : type === "DATE" ? v?.date : v?.text;
    if (v && (value == null || (type === "SINGLE_SELECT" && !options.some((o) => o.id === value))))
      throw Error("project.stale");
    fields.push({ id, name, type, options, value: value ?? null });
  }
  return fields;
}

// Derive both node IDs from an authorized page. Never let the caller look up an arbitrary
// Project item or repository through a personal token covering more than one installation.
export async function privateProjectDetails(
  db: Database,
  access: GitHubAppAccess,
  read: PersonalRead,
  input: Identity & { number: number; remoteProject: string; cursor?: string; issueId: string; url: string },
): Promise<PrivateProjectDetails> {
  const matches: PrivateTarget[] = [];
  await readPrivatePage(db, access, read, input, (t) => {
    if (t.issueId === input.issueId && t.url === input.url) matches.push(t);
  });
  const target = matches[0];
  if (matches.length !== 1 || !target?.itemId) throw Error("project.denied");
  const variables = { number: input.number, itemId: target.itemId, repositoryId: target.repositoryId };
  const sameRepo = (r?: RepoRef) =>
    r?.id === target.repositoryId && r.nameWithOwner === target.repository && r.visibility === "PRIVATE";
  function verify(result: DetailsResult) {
    const project = result.organization?.projectV2,
      item = result.item,
      issue = item?.content;
    if (
      project?.id !== input.remoteProject ||
      project.public !== false ||
      item?.project?.id !== project.id ||
      item.project.public !== false ||
      item.id !== target?.itemId ||
      issue?.__typename !== "Issue" ||
      issue.id !== input.issueId ||
      issue.url !== input.url ||
      !sameRepo(issue.repository) ||
      !sameRepo(result.repository) ||
      result.repository.isArchived !== false
    )
      throw Error("project.denied");
    return issue;
  }
  const team = await projectApi(db, access, input)<DetailsResult>(projectQueries.PrivateDetails, variables);
  const shared = verify(team);
  const personal = await read<DetailsResult>(projectQueries.PrivateDetails, variables);
  const issue = verify(personal);
  if (shared.updatedAt !== issue.updatedAt || shared.title !== issue.title || shared.body !== issue.body)
    throw Error("project.stale");
  await projectBinding(db, input);
  const comments = issue.comments;
  return {
    ...target,
    title: issue.title,
    body: issue.body,
    updatedAt: issue.updatedAt,
    editable:
      issue.viewerCanUpdate === true &&
      issue.locked === false &&
      personal.item.isArchived === false &&
      team.item.isArchived === false,
    labels: completeList(issue.labels),
    availableLabels: completeList(personal.repository.labels),
    assignees: completeList(issue.assignees),
    assignableUsers: completeList(personal.repository.assignableUsers),
    fields: detailFields(personal),
    comments: comments.nodes.map(({ id, url, author, body, createdAt }) => ({
      id,
      url,
      author: author?.login ?? null,
      body,
      createdAt,
    })),
    hasOlderComments: comments.pageInfo.hasPreviousPage,
  };
}
