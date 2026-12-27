import { type ApiClient, ApiError } from "@agenteschat/client";
import { type RecordApp, rights, templates } from "@agenteschat/client/lib/studio-data";
import { ORG_ID } from "../fake-api";

export const foo = "858cd2e4-9f18-4661-95df-a22000b55d34",
  draftId = "92c75753-b422-4d2a-be4a-cdc313539939";
export const main = "a".repeat(64),
  head = "b".repeat(64),
  digest = "c".repeat(64);
export function sampleStudio(api: ApiClient, canManage = true) {
  const calls: { action: string; input: object }[] = [];
  const providers = {
    github: false,
    deployments: false,
    isolatedDevelopment: false,
    managedData: false,
    preview: "static",
    defaultFramework: "static",
    serviceOrigin: null,
    rates: { backend: 0, domain: 0, deploy: 0, sandbox: 0, build: 0 },
    regions: ["auto"],
  };
  const app: RecordApp = {
    appId: foo,
    category: "Example",
    name: "Time report",
    kind: "managed",
    head: main,
    rights: canManage ? [...rights] : ["run"],
    description: "Example app",
    audience: "workspace",
    revision: 1,
    releaseId: null,
    ownerId: "owner",
    template: "dashboard",
    backend: "static",
  };
  const draft = {
    appId: foo,
    draftId,
    base: main,
    head,
    state: "submitted",
    title: "Quick update",
    branch: "draft",
    ownerId: "owner",
    editable: true,
    conflicts: [],
    runtime: "stopped",
    updatedAt: "2026-12-27T00:00:00Z",
  };
  const setup = {
    providers,
    region: "auto",
    requiresReview: true,
    creationCents: 0,
    repositoryOwner: null,
    managedSource: true,
    requiresSpendApproval: false,
    hostingEstimateRequired: false,
    warnings: [],
  };
  const session = { access: true, revision: digest, approved: false, active: null as string | null };
  const request = {
    jobId: "sample",
    state: "approval",
    kind: "publish",
    estimatedCents: 0,
    previous: null,
    version: main,
    approval: "proof",
    digest,
    updatedAt: draft.updatedAt,
  };
  api.studio = async <T>(org: string, action: string, input: object = {}) => {
    if (org !== ORG_ID) throw new Error("Unexpected workspace");
    calls.push({ action, input });
    const args = input as Record<string, unknown>;
    if (action === "catalog") {
      const items = session.access && args.filter !== "pinned" ? [app] : [];
      return {
        items,
        canCreate: canManage,
        total: items.length,
        next: null,
        manageLinks: false,
        region: "auto",
        review: true,
        providers,
        templates,
      } as T;
    }
    if (!session.access) throw new Error("revoked");
    switch (action) {
      case "plan":
        return setup as T;
      case "context":
        return app as T;
      case "drafts":
        return [{ ...draft }] as T;
      case "history":
        return {
          items: [
            {
              draftId,
              sha: main,
              parent: null,
              message: "First version",
              author: "author",
              createdAt: draft.updatedAt,
            },
          ],
          next: null,
        } as T;
      case "review":
        return {
          currentMain: main,
          candidate: head,
          base: main,
          head,
          draftId,
          conflicts: [],
          changed: ["index.html"],
          changedCount: 1,
          independentReview: false,
          status: "ready",
          digest: session.revision,
          approved: session.approved,
          review: [],
          migrations: [],
        } as T;
      case "changes":
        return {
          items: [{ path: "index.html", before: main, after: head }],
          total: 1,
          next: null,
          before: { content: "from" },
          after: { content: "to" },
        } as T;
      case "tree":
        return { items: [{ path: "index.html", hash: head, bytes: 12 }], total: 1, next: null } as T;
      case "read":
        return { path: "index.html", content: "private file", size: 12, hash: head, next: null } as T;
      case "releases":
        return { active: session.active, versions: [], releases: [], jobs: [request], next: null } as T;
      case "restore":
        if (args.expected !== draft.head) throw new ApiError(409, "conflict", "Changed revision");
        return {} as T;
      case "approve":
      case "publication":
        return {} as T;
      default:
        throw new Error("Unexpected operation " + action);
    }
  };
  return { calls, app, session, draft };
}
