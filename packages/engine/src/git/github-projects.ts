import type { Database } from "@agenteschat/db";
import type { TitleProvider } from "../project-reconcile";
import type { ProjectContext } from "../project-sync";
import { type Fields, type ProjectMappings, selects, validOption } from "../project-sync-fields";
import { installationToken } from "./github-app";
import type { GitHubAppAccess } from "./github-call";
import { projectQueries } from "./github-project-read-queries";
import { type Identity, projectApi, projectBinding, projectRepositories } from "./github-projects-api";

export { discoverGitHubProjects } from "./github-projects-api";
export { publishProjectTask } from "./github-projects-publish";

const query = `query PublicProject($owner:String!,$number:Int!,$cursor:String,$description:Boolean!,$mapped:Boolean!,$labels:Boolean!,$people:Boolean!,$drafts:Boolean!,$parents:Boolean=false){
 organization(login:$owner){
 projectV2(number:$number){
 id public items(first:25,after:$cursor){
 pageInfo{hasNextPage endCursor}
 nodes{id content{__typename ... on DraftIssue @include(if:$drafts){id title body @include(if:$description)} ... on Issue{id title url viewerCanUpdate locked body @include(if:$description) repository{id visibility nameWithOwner labels(first:100) @include(if:$labels){nodes{id}}}
 labels(first:100) @include(if:$labels){nodes{id} pageInfo{hasNextPage}}
 parent @include(if:$parents){id repository{id visibility}}
 assignees(first:100) @include(if:$people){nodes{databaseId login}}
 }}
 fieldValues(first:100) @include(if:$mapped){pageInfo{hasNextPage} nodes{
 ... on ProjectV2ItemFieldSingleSelectValue {optionId name field{...on ProjectV2FieldCommon{id name}}}
 ... on ProjectV2ItemFieldDateValue {date field{...on ProjectV2FieldCommon{id}}}
 }}
 }
 }
 }
 }
}`;

interface ProjectPage {
  id: string;
  public: boolean;
  items: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<{
      id: string;
      content?: {
        __typename?: string;
        id?: string;
        title?: string;
        viewerCanUpdate?: boolean;
        locked?: boolean;
        body?: string;
        url?: string;
        repository?: { id: string; visibility: string; nameWithOwner?: string; labels?: { nodes: { id: string }[] } };
        labels?: { nodes: { id: string }[]; pageInfo: { hasNextPage: boolean } };
        parent?: { id: string; repository: { id: string; visibility: string } } | null;
        assignees?: { nodes: { databaseId: number | null; login: string }[] };
      } | null;
      fieldValues?: {
        nodes: Array<{ field?: { id: string; name?: string }; name?: string; date?: string; optionId?: string } | null>;
        pageInfo: { hasNextPage: boolean };
      };
    }>;
  };
}

/** Ignore missing, deleted, incompatible and unmapped values. Never infer a clear from their absence. */
export function publicProjectPage(
  page: ProjectPage,
  expectedId: string,
  destinations: ReadonlySet<string>,
  m: ProjectMappings = {},
) {
  if (page.public !== true || page.id !== expectedId) throw new Error("project.denied");
  const { nodes, pageInfo } = page.items;
  if (pageInfo.hasNextPage && !pageInfo.endCursor) throw new Error("project.cursor");
  return {
    items: nodes.flatMap(({ id: itemId, content, fieldValues }) => {
      if (!content?.id || !content.title) return [];
      const draft = m.includeDrafts && content.__typename === "DraftIssue";
      if (!draft && (content.repository?.visibility !== "PUBLIC" || !destinations.has(content.repository.id)))
        return [];
      const fields: Fields = { title: content.title, itemId, destination: content.repository?.id ?? null };
      if (
        m.parent === "inbound" &&
        content.parent?.repository?.visibility === "PUBLIC" &&
        destinations.has(content.parent.repository.id)
      ) {
        fields.parent = content.parent.id;
        fields.parentDestination = content.parent.repository.id;
      }
      if (draft) fields.draft = "true";
      if (m.assignees === "inbound" && content.assignees) {
        fields.assigneeIds = JSON.stringify(
          content.assignees.nodes.flatMap((user) => (user?.databaseId ? [String(user.databaseId)] : [])).sort(),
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
        }
      }
      if (content.url) fields.url = content.url;
      if (m.description && m.description !== "off" && typeof content.body === "string")
        fields.description = content.body;
      for (const value of fieldValues?.nodes ?? []) {
        const id = value?.field?.id;
        if (!id || !value) continue;
        if (m.dueDate?.id === id && value.date && m.dueDate.direction !== "off") fields.dueDate = value.date;
        for (const key of selects) {
          const opt = m[key];
          if (opt?.id !== id || !value.optionId || opt.direction === "off") continue;
          const matches = Object.entries(opt.options).filter(
            ([local, remote]) => validOption(key, local) && remote === value.optionId,
          );
          const match = matches[0];
          if (matches.length === 1 && match) fields[key] = match[0];
        }
      }
      return [{ id: content.id, fields }];
    }),
    ...(pageInfo.hasNextPage && pageInfo.endCursor ? { next: pageInfo.endCursor } : {}),
  };
}

export function githubProjects(
  db: Database,
  access: GitHubAppAccess,
  selection: {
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
      const { title, description } = change.values;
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
      } else if (title || description !== undefined) {
        if (!(await authorized(ctx))) throw Error("project.denied");
        const result = await call<{ updateIssue: { issue: { id: string; title: string; body: string } } }>(
          "mutation PublishIssue($input:UpdateIssueInput!){updateIssue(input:$input){issue{id title body}}}",
          { input: { id: change.resource, title, body: description, clientMutationId: change.delivery } },
          { issues: "write" },
        );
        const saved = result.updateIssue?.issue;
        if (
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
        mapped: !!(m.priority || m.status || m.column || m.dueDate),
        labels: !!m.labels && m.labels.direction !== "off",
        drafts: !!m.includeDrafts,
        people: m.assignees === "inbound",
        parents: m.parent === "inbound",
      });
      const page = result.organization?.projectV2;
      if (!page || !(await authorized(ctx))) throw Error("project.denied");
      const allowed = await projectRepositories(db, access, identity(ctx));
      const selected = new Set(allowed.filter((r) => selection.destinations.has(r.id)).map((r) => r.id));
      if (!selected.size) throw Error("project.denied");
      return publicProjectPage(page, ctx.remoteProject, selected, m);
    },
  };
}

export { query as projectPageQuery };

type PersonalRead = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;
type PrivateView = {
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
  const ids = installed
    .filter((r) => user.items.nodes.some((n) => n?.content?.repository?.id === r.id))
    .map((r) => r.id);
  const repositories = new Map<string, string>();
  const privateRepos = new Set<string>();
  if (ids.length) {
    const personal = await read<{ nodes: ({ id: string; nameWithOwner: string; visibility: string } | null)[] }>(
      projectQueries.PrivateRepositories,
      { ids },
    );
    for (const repo of personal.nodes)
      if (
        repo &&
        ids.includes(repo.id) &&
        repo.nameWithOwner.toLowerCase().startsWith(`${binding.accountLogin.toLowerCase()}/`) &&
        installed.some((r) => r.id === repo.id && r.name.toLowerCase() === repo.nameWithOwner.toLowerCase())
      ) {
        repositories.set(repo.id, repo.nameWithOwner);
        if (repo.visibility === "PRIVATE" && installed.some((r) => r.id === repo.id && r.private))
          privateRepos.add(repo.id);
      }
  }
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
    const editable =
      issue.viewerCanUpdate === true &&
      issue.locked === false &&
      repo.visibility === "PRIVATE" &&
      privateRepos.has(repo.id) &&
      shared.repository?.visibility === "PRIVATE" &&
      shared.title === issue.title &&
      shared.url === issue.url;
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
  const info = user.items.pageInfo;
  return { projects: [], items, ...(info.hasNextPage && info.endCursor ? { next: info.endCursor } : {}) };
}
