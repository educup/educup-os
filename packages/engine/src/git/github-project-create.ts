import { and, type Database, eq, isNull, schema } from "@agenteschat/db";
import { installationProjectGrants } from "./github-app";
import type { GitHubAppAccess } from "./github-call";
import { type Identity, projectApi, projectBinding } from "./github-projects-api";

type Request = Identity & {
  projectId: string;
  owner: string;
  title: string;
  visibility: "private" | "public";
  confirm: true;
};
type Remote = { id: string; number: number; public: boolean; title: string };
const fields = "id number public title";
const write = { organization_projects: "write" } as const;
const uncertain = () => ({ stage: "check" as const });

// Only the original requester can resume a partially created board. A timeout on
// create requires discovery, never replay. A visibility change can safely resume.
export async function createGitHubProject(db: Database, access: GitHubAppAccess, c: Request) {
  const binding = await projectBinding(db, c);
  const app = access.app();
  if (
    !app ||
    c.confirm !== true ||
    binding.accountLogin !== c.owner ||
    !c.title.trim() ||
    !["private", "public"].includes(c.visibility)
  )
    throw Error("project.denied");
  const { issueProjects: local, githubProjectCreations: requests, projectIntegrations: links } = schema;
  const where = and(eq(local.orgId, c.orgId), eq(local.id, c.projectId), isNull(local.archivedAt));
  const [project] = await db.select({ name: local.name }).from(local).where(where);
  if (!project || project.name !== c.title) throw Error("project.denied");
  const grants = await installationProjectGrants(app, access.http, binding.installationId);
  if (grants.organization_projects !== "write" || grants.issues === "none") throw Error("project.denied");
  const call = projectApi(db, access, c);
  const { organization } = await call<{ organization: { id: string; login: string } }>(
    "query ProjectOwner($owner:String!){organization(login:$owner){id login}}",
    {},
    write,
  );
  if (!organization?.id || organization.login !== c.owner) throw Error("project.denied");
  const [link] = await db
    .select({ id: links.projectId })
    .from(links)
    .where(and(eq(links.orgId, c.orgId), eq(links.projectId, c.projectId)));
  if (link) throw Error("project.denied");
  const { actorId, orgId, projectId, title, visibility, installation: connectionId } = c;
  const match = and(
    eq(requests.projectId, projectId),
    eq(requests.orgId, orgId),
    eq(requests.actorId, actorId),
    eq(requests.connectionId, connectionId),
    eq(requests.title, title),
    eq(requests.visibility, visibility),
  );
  const [claimed] = await db
    .insert(requests)
    .values({ actorId, orgId, projectId, title, visibility, connectionId, provider: "github" })
    .onConflictDoNothing()
    .returning();
  const row = claimed ?? (await db.select().from(requests).where(match))[0];
  if (!row) throw Error("project.denied");
  let id = row.remoteId,
    number = row.number;
  if (claimed) {
    try {
      const result = await call<{ createProjectV2: { projectV2: Remote } }>(
        `mutation NewBoard($id:ID!,$title:String!){createProjectV2(input:{ownerId:$id,title:$title}){projectV2{${fields}}}}`,
        { id: organization.id, title },
        write,
      );
      const board = result.createProjectV2.projectV2;
      if (!board?.id || !board.number || board.title !== title || board.public !== false) return uncertain();
      id = board.id;
      number = board.number;
      await db.update(requests).set({ remoteId: id, number }).where(match);
    } catch {
      return uncertain();
    }
  }
  if (!id || !number) return uncertain();
  if (visibility === "public" && !row.ready) {
    try {
      const current = await call<{ organization: { projectV2: Remote } }>(
        `query CheckBoard($owner:String!,$number:Int!){organization(login:$owner){projectV2(number:$number){${fields} items(first:1){totalCount}}}}`,
        { number },
        write,
      );
      const board = current.organization.projectV2 as Remote & { items: { totalCount: number } };
      if (board.id !== id || board.title !== title || board.items.totalCount !== 0) return uncertain();
      if (!board.public) {
        const result = await call<{ updateProjectV2: { projectV2: Remote } }>(
          `mutation PublishBoard($id:ID!){updateProjectV2(input:{projectId:$id,public:true}){projectV2{${fields}}}}`,
          { id },
          write,
        );
        if (result.updateProjectV2.projectV2.id !== id || !result.updateProjectV2.projectV2.public)
          return { stage: "private" as const };
      }
    } catch {
      return { stage: "private" as const };
    }
  }
  await projectBinding(db, c);
  await db.update(requests).set({ ready: 1 }).where(match);
  return { stage: "ready" as const, id, number };
}
