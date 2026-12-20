import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { guardGithubIssue } from "../github-task-matches";
import { projectPageDigest } from "../project-reconcile";
import { enqueueProjectChange } from "../project-sync";
import { queueTaskFields } from "../project-sync-outbox";
import type { GitHubAppAccess } from "./github-call";
import { type Identity, projectApi, projectBinding, projectRepositories } from "./github-projects-api";

type Publication = Identity & {
  projectId: string;
  taskId: string;
  destination: string | null;
  expectedTitle: string;
  asDraft: boolean;
  convertDraft?: boolean;
};
const {
  issues,
  issueProjects,
  projectIntegrations: configs,
  taskExternalLinks: links,
  projectSyncEvents: events,
  projectItemLinks: items,
} = schema;

/** Explicitly release a title only. Reserve before creating so an ambiguous response cannot create a second issue. */
/**
 * What GitHub holds right after a task is published: its title and an empty body (neither mutation sends one). A mapped
 * description then differs only locally, and its queued edit (below) lets the next pass publish it instead of reading
 * the task's own text as a conflict with GitHub's empty body.
 */
const publishedBase = (title: string) => ({ title, description: "" });

export async function publishProjectTask(db: Database, access: GitHubAppAccess, input: Publication) {
  const { orgId, actorId, projectId, taskId, destination, expectedTitle, asDraft } = input;
  if (!expectedTitle.trim() || asDraft !== (destination === null)) throw Error("project.denied");
  const connectionId = input.installation,
    provider = "github";
  const scope = { orgId, connectionId, provider };
  const where = and(
    eq(configs.orgId, orgId),
    eq(configs.projectId, projectId),
    eq(configs.provider, provider),
    eq(configs.connectionId, connectionId),
    eq(configs.state, "active"),
    eq(configs.mode, "two-way"),
  );
  const task = and(
    eq(issues.orgId, orgId),
    eq(issues.projectId, projectId),
    eq(issues.id, taskId),
    eq(issues.title, expectedTitle),
    eq(issues.restricted, false),
    isNull(issues.channelId),
    isNull(issues.githubUrl),
  );
  const [config] = await db.select().from(configs).where(where);
  if (!config) throw Error("project.denied");
  const { remoteProject, version } = config;
  const settings = config.settings as {
    actorId: string;
    destinations: string[];
    number: number;
    mappings?: { repositoryPolicy?: string; includeDrafts?: boolean };
  };
  if (asDraft && (settings.mappings?.repositoryPolicy !== "draft" || !settings.mappings.includeDrafts))
    throw Error("project.denied");
  if (actorId !== settings.actorId || (destination && !settings.destinations.includes(destination)))
    throw Error("project.denied");
  const binding = await projectBinding(db, input);
  const call = projectApi(db, access, input);
  const check = async () => {
    const [fresh] = await db.select().from(configs).where(where);
    if (
      !fresh ||
      fresh.version !== version ||
      fresh.remoteProject !== remoteProject ||
      projectPageDigest(fresh.settings) !== projectPageDigest(config.settings) ||
      !(
        await db
          .select()
          .from(issueProjects)
          .where(and(eq(issueProjects.orgId, orgId), eq(issueProjects.id, projectId), isNull(issueProjects.archivedAt)))
      )[0] ||
      !(await db.select().from(issues).where(task))[0]
    )
      throw Error("project.stale");
    if (destination && !(await projectRepositories(db, access, input)).some((repo) => repo.id === destination))
      throw Error("project.denied");
    const data = await call<{
      organization: { projectV2: { id: string; public: boolean } };
      node?: { id: string; owner: { login: string }; visibility: string; isArchived: boolean };
    }>(
      `query Audience($owner:String!,$number:Int!${destination ? ",$repo:ID!" : ""}){organization(login:$owner){projectV2(number:$number){id public}} ${destination ? "node(id:$repo){... on Repository{id owner{login} visibility isArchived}}" : ""}}`,
      { number: settings.number, repo: destination },
    );
    const project = data.organization?.projectV2;
    if (
      !project?.public ||
      project.id !== remoteProject ||
      (destination &&
        (data.node?.visibility !== "PUBLIC" ||
          data.node.id !== destination ||
          data.node.owner.login.toLowerCase() !== binding.accountLogin.toLowerCase() ||
          data.node.isArchived))
    )
      throw Error("project.denied");
  };
  const delivery = projectPageDigest(["publish", orgId, taskId]);
  const event = and(
    eq(events.orgId, orgId),
    eq(events.provider, provider),
    eq(events.connectionId, connectionId),
    eq(events.delivery, delivery),
  );
  const existing = and(eq(links.orgId, orgId), eq(links.taskId, taskId));
  const revision = projectPageDigest([delivery, expectedTitle, remoteProject, destination, version]);
  await check();
  if (input.convertDraft) {
    if (!destination || asDraft) throw Error("project.denied");
    const [link] = await db
      .select()
      .from(links)
      .where(
        and(existing, eq(links.provider, provider), eq(links.connectionId, connectionId), isNull(links.destination)),
      );
    if (!link) throw Error("project.denied");
    const draftWhere = and(
      eq(items.orgId, orgId),
      eq(items.provider, provider),
      eq(items.connectionId, connectionId),
      eq(items.remoteProject, remoteProject),
      eq(items.resourceId, link.resourceId),
    );
    const [draft] = await db.select().from(items).where(draftWhere);
    if (!draft) throw Error("project.stale");
    const { itemId } = draft;
    type Converted = {
      id: string;
      project: { id: string; public: boolean };
      content: {
        id: string;
        url?: string;
        title: string;
        body: string;
        repository?: { id: string; visibility: string };
      };
    };
    const fields =
      "id project{id public} content{... on DraftIssue{id title body} ... on Issue{id url title body repository{id visibility}}}";
    const { node } = await call<{ node: Converted }>(
      `query CurrentItem($id:ID!){node(id:$id){... on ProjectV2Item{${fields}}}}`,
      { id: itemId },
    );
    if (
      node?.id !== itemId ||
      node.project?.id !== remoteProject ||
      !node.project.public ||
      node.content?.title !== expectedTitle ||
      node.content.body
    )
      throw Error("project.stale");
    // Conversion is addressed by immutable item ID. Resolve a lost response by reading the same card.
    let result = node;
    if (node.content.id === link.resourceId && !node.content.repository) {
      await check();
      const data = await call<{ convertProjectV2DraftIssueItemToIssue: { item: Converted } }>(
        `mutation Convert($input:ConvertProjectV2DraftIssueItemToIssueInput!){convertProjectV2DraftIssueItemToIssue(input:$input){item{${fields}}}}`,
        { input: { itemId, repositoryId: destination, clientMutationId: revision } },
        { issues: "write", organization_projects: "write" },
      );
      result = data.convertProjectV2DraftIssueItemToIssue.item;
    }
    if (
      result?.id !== itemId ||
      result.project?.id !== remoteProject ||
      !result.project.public ||
      result.content?.repository?.id !== destination ||
      result.content.repository.visibility !== "PUBLIC" ||
      !result.content.url ||
      !result.content.id
    )
      throw Error("project.unconfirmed");
    const resourceId = result.content.id,
      url = result.content.url;
    await db.transaction(async (tx) => {
      if (!(await tx.select().from(issues).where(task).for("update"))[0]) throw Error("project.stale");
      await guardGithubIssue(tx, orgId, url, taskId);
      const [updated] = await tx
        .update(links)
        .set({ resourceId, destination, revision })
        .where(and(existing, eq(links.resourceId, link.resourceId), eq(links.revision, link.revision)))
        .returning();
      if (!updated) throw Error("project.stale");
      await tx.update(items).set({ resourceId }).where(draftWhere);
      await tx.update(issues).set({ githubUrl: url, updatedAt: new Date() }).where(task);
      await tx.update(events).set({ resourceId }).where(event);
    });
    return { resourceId, itemId, url };
  }
  const prior = await db.transaction(async (tx) => {
    if (!(await tx.select().from(issues).where(task).for("update"))[0]) throw Error("project.stale");
    const [link] = await tx.select().from(links).where(existing);
    if (link) {
      if (
        link.revision !== revision ||
        link.connectionId !== connectionId ||
        link.destination !== destination ||
        (await tx.select().from(events).where(event))[0]?.checkpoint !== "attach"
      )
        throw Error("project.stale");
      return link.resourceId;
    }
    if (!(await enqueueProjectChange(tx, { ...scope, actorId, remoteProject, version }, delivery, taskId, "local")))
      throw Error("project.pending");
    await tx.update(events).set({ checkpoint: "creating", attempts: 1 }).where(event);
    return null;
  });
  let resourceId: string,
    itemId: string,
    url: string | null = null;
  if (asDraft) {
    const result = await call<{ addProjectV2DraftIssue: { projectItem: { id: string; content: { id: string } } } }>(
      "mutation Draft($input:AddProjectV2DraftIssueInput!){addProjectV2DraftIssue(input:$input){projectItem{id content{... on DraftIssue{id}}}}}",
      { input: { projectId: remoteProject, title: expectedTitle, clientMutationId: delivery } },
      { organization_projects: "write" },
    );
    const draft = result.addProjectV2DraftIssue?.projectItem;
    if (!draft?.id || !draft.content?.id) throw Error("project.unconfirmed");
    resourceId = draft.content.id;
    itemId = draft.id;
  } else {
    if (prior) resourceId = prior;
    else {
      const result = await call<{ createIssue: { issue: { id: string; repository: { id: string } } } }>(
        "mutation Create($input:CreateIssueInput!){createIssue(input:$input){issue{id repository{id}}}}",
        { input: { repositoryId: destination, title: expectedTitle, clientMutationId: delivery } },
        { issues: "write" },
      );
      const issue = result.createIssue?.issue;
      if (!issue?.id || issue.repository?.id !== destination) throw Error("project.unconfirmed");
      resourceId = issue.id;
      await db.transaction(async (tx) => {
        await tx
          .insert(links)
          .values({ ...scope, resourceId, taskId, destination, base: publishedBase(expectedTitle), revision });
        await tx.update(events).set({ checkpoint: "attach", resourceId }).where(event);
      });
    }
    await check();
    const result = await call<{
      addProjectV2ItemById: { item: { id: string; content: { id: string; url: string; repository: { id: string } } } };
    }>(
      "mutation Attach($input:AddProjectV2ItemByIdInput!){addProjectV2ItemById(input:$input){item{id content{... on Issue{id url repository{id}}}}}}",
      { input: { projectId: remoteProject, contentId: resourceId, clientMutationId: delivery } },
      { organization_projects: "write", issues: "read" },
    );
    const item = result.addProjectV2ItemById?.item;
    if (!item?.id || item.content?.id !== resourceId || item.content.repository?.id !== destination)
      throw Error("project.unconfirmed");
    itemId = item.id;
    url = item.content.url;
  }
  await db.transaction(async (tx) => {
    if (!(await tx.select().from(issues).where(task).for("update"))[0]) throw Error("project.stale");
    await guardGithubIssue(tx, orgId, url, taskId);
    if (asDraft)
      await tx
        .insert(links)
        .values({ ...scope, resourceId, taskId, destination, base: publishedBase(expectedTitle), revision });
    if (url) await tx.update(issues).set({ githubUrl: url, updatedAt: new Date() }).where(task);
    await tx.insert(items).values({ ...scope, remoteProject, itemId, resourceId, fields: { title: expectedTitle } });
    await tx.update(events).set({ checkpoint: "done", resourceId }).where(event);
    // The person who published it also sends its description when the connection publishes descriptions: queued as
    // their own edit, the one path a pass may write a field by, so the next pass sends it (`queuedTaskFields`).
    const [published] = await tx
      .select()
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.id, taskId)));
    if (published?.description)
      await queueTaskFields(tx, published, { type: "person", id: actorId }, { description: published.description });
  });
  return { resourceId, itemId, url };
}
