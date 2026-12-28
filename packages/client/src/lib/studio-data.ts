import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { newClientId } from "../api/queries";
import type { Values } from "./studio-link";
import { externalOrigin, panels } from "./studio-link";

export * from "./studio-link";
export const rights = [
  "run",
  "records",
  "team",
  "decide",
  "source",
  "edit",
  "review",
  "publish",
  "access",
  "tokens",
  "configure",
  "spend",
  "domains",
  "archive",
] as const;
export type Right = (typeof rights)[number];
export const audiences = ["personal", "grants", "workspace", "public", "hybrid"] as const;
export type Audience = (typeof audiences)[number];
export const templates = ["dashboard", "crud", "utility", "website", "portal", "blank", "leave"] as const;
export type Template = (typeof templates)[number];
export const backends = ["static", "managed", "external"] as const;
export type Backend = (typeof backends)[number];
export const projectAudiences = (internalOnly?: boolean) =>
  internalOnly ? audiences.filter((value) => value !== "public" && value !== "hybrid") : audiences;
export const projectBackends = (internalOnly?: boolean) =>
  internalOnly ? backends.filter((value) => value !== "managed") : backends;
export type Project = {
  appId: string;
  name: string;
  description: string;
  category: string;
  template: Template;
  backend: Backend;
  audience: Audience;
  framework: "static" | "vite";
};
export type Grant = { kind: "user" | "role"; id: string; rights: Right[] };
export type RecordApp = {
  appId: string;
  name: string;
  category: string;
  description: string;
  audience: Audience;
  ownerId: string;
  kind: "link" | "managed";
  rights: Right[];
  favorite?: boolean;
  pinned?: boolean;
  openedAt?: string | null;
  revision: number;
  releaseId: string | null;
  head?: string;
  updatedAt?: string;
  url?: string;
  template?: Template;
  backend?: Backend;
  source?: {
    kind: string;
    repository?: string;
    owner?: string;
    branch?: string;
    gitSha?: string;
    url?: string;
    installationId?: string;
  };
  grants?: Grant[];
  review?: boolean;
  automatic?: boolean;
  budgetCents?: number;
  effectiveReview?: boolean;
  effectiveAutomatic?: boolean;
  transfer?: Values;
  repositoryStatus?: string;
  releaseStage?: "draft" | "accepted" | "live";
};
type BudgetAlert = "ok" | "disabled" | "near_limit" | "limit";
export type Usage = {
  appAlert?: BudgetAlert;
  workspaceAlert?: BudgetAlert;
  app: number;
  appCap: number;
  reserved: number;
  workspace: number;
  workspaceCap: number;
};

export function budgetWarnings({ workspaceAlert, appAlert }: Usage) {
  const keys: ("workspaceNear" | "workspaceFull" | "appNear" | "appFull")[] = [];
  if (workspaceAlert === "limit") keys.push("workspaceFull");
  if (workspaceAlert === "near_limit") keys.push("workspaceNear");
  if (appAlert === "limit") keys.push("appFull");
  if (appAlert === "near_limit") keys.push("appNear");
  return keys;
}

export type Policy = {
  revision: number;
  appLimit: number;
  membersCreate: boolean;
  review: boolean;
  budgetCents: number;
  automatic: boolean;
  region: string;
  installationId: string | null;
  repositoryOwner: string | null;
};
export type Features = {
  internalOnly?: boolean;
  github: boolean;
  deployments: boolean;
  managedData: boolean;
  isolatedDevelopment: boolean;
  preview: "live" | "static";
  defaultFramework: "static" | "vite";
  serviceOrigin: string | null;
  rates: Record<"sandbox" | "domain" | "build" | "deploy" | "backend", number>;
  regions: string[];
};
export type Catalog = {
  items: RecordApp[];
  total: number;
  next: number | null;
  canCreate: boolean;
  manageLinks: boolean;
  repository?: { installationId: string; owner: string };
  templates: Template[];
  review: boolean;
  region: string;
  policy?: Policy;
  hostLimitCents?: number;
  providers: Features;
};
export type Setup = {
  region: string;
  repositoryOwner: string | null;
  managedSource: boolean;
  requiresSpendApproval: boolean;
  creationCents: number;
  hostingEstimateRequired: boolean;
  requiresReview: boolean;
  warnings: string[];
  providers: Features;
};
export type Draft = {
  appId: string;
  draftId: string;
  ownerId: string;
  agentId?: string;
  editable?: boolean;
  state: string;
  head: string;
  base: string;
  updatedAt: string;
  branch: string;
  title: string;
  runtime: "ready" | "stopped";
  conflicts: string[];
};
export type Page<T> = { items: T[]; next: number | null };
export type Receipt = {
  receiptId: string;
  operation: string;
  status: string;
  approval: string;
  args: Values;
  expired: boolean;
  clientId?: string | null;
  releaseId: string;
  expiresAt: string;
  result?: unknown;
};
export type Bundle = { entry: string; files: Record<string, string>; digest: string };
export type Identity = {
  appId: string;
  releaseId: string;
  version: string;
  name: string;
  environment: string;
  identity: { subject: string } | null;
  permissions: string[];
  teams: { id: string; label: string }[];
  operations: { id: string; description: string; approval: string }[];
  functions?: string[];
  connections?: string[];
};
export type Runtime = Identity & { bundle: Bundle };
export type Handle = { appId: string; token: string; releaseId: string; expiresAt: string };
export type Preview = { environment: string; revision: string; bundle: Bundle };
export type Row = { title: string; detail?: string; id: string; selection: string; start?: string; end?: string };
export type Review = { approval: string; items: Row[]; model?: { estimate: number; model: string } };
export type Job = {
  jobId: string;
  kind: string;
  state: string;
  environment: string;
  attempts: number;
  updatedAt: string;
  estimatedCents: number;
  spentCents?: number;
  approval?: string;
  digest?: string;
  version?: string;
  restored?: string;
  previous?: string;
  releaseId?: string;
  code?: string;
  lastApplied?: string;
  pull?: number;
  link?: string;
  output?: string;
  exitCode?: number;
  retry?: string;
  estimate?: string;
  draftId?: string;
  revision?: string;
  additions?: string[];
};
export type Version = { sha: string; digest: string; createdAt: string; actorId: string };
export type Release = Version & {
  id: string;
  previous: string | null;
  restored: string | null;
  origin?: string;
  build?: string;
  deployment?: string;
  schemaSource?: string;
  verified?: boolean;
  schemaRevision?: string;
  functions?: { version: number; slug: string };
};
export type Ledger = {
  active: string | null;
  jobs: Job[];
  versions: Version[];
  releases: Release[];
  next: number | null;
};
export function changedDecision(data: Ledger, reviewed: Job) {
  const latest = data.jobs.find((j) => j.jobId === reviewed.jobId);
  return (
    data.active !== reviewed.previous ||
    latest?.state !== "approval" ||
    !reviewed.approval ||
    latest.approval !== reviewed.approval ||
    latest.estimatedCents !== reviewed.estimatedCents ||
    latest.version !== reviewed.version ||
    latest.digest !== reviewed.digest
  );
}
export type Token = {
  id: string;
  name: string;
  kind: string;
  rights: string[];
  expiresAt: string;
  revokedAt?: string;
  appId?: string;
};
export const allowed = (app: RecordApp, ...oneOf: Right[]) => oneOf.some((r) => app.rights.includes(r));
export const canManage = (app: RecordApp) =>
  app.kind === "managed" &&
  allowed(app, "edit", "source", "review", "publish", "archive", "configure", "spend", "access", "tokens", "domains");
export const milestones = ["draft", "submitted", "accepted", "live"] as const;
type PublicationProgress = { stage: (typeof milestones)[number] } & (
  | {
      target: "changes" | "versions" | "overview";
      label: "reviewChanges" | "viewReleases" | "drafts";
      hint?: "reviewByAnother" | "needsPublisher" | "resume";
    }
  | { stage: "draft" | "submitted" | "live" }
);
export function publicationProgress(app: RecordApp, userId: string, draft?: Draft): PublicationProgress | undefined {
  if (!allowed(app, "source")) return;
  const stage =
    draft && draft.state !== "accepted" ? (draft.state === "submitted" ? "submitted" : "draft") : app.releaseStage;
  if (!stage) return;
  if (stage === "accepted")
    return {
      stage,
      target: "versions",
      label: "viewReleases",
      hint: allowed(app, "publish", "edit") ? undefined : "needsPublisher",
    } as const;
  if (!draft || stage === "live") return { stage } as const;
  if (draft.state === "sleeping") return { stage, target: "overview", label: "drafts", hint: "resume" } as const;
  return {
    stage,
    target: "changes",
    label: "reviewChanges",
    hint: stage === "submitted" && app.effectiveReview && draft.ownerId === userId ? "reviewByAnother" : undefined,
  } as const;
}

export function panelsFor(app: RecordApp) {
  return panels.filter((p) => {
    switch (p) {
      case "preview":
      case "code":
      case "changes":
        return allowed(app, "source");
      case "versions":
        return allowed(app, "source", "publish", "edit", "review");
      case "logs":
        return allowed(app, "configure", "source", "publish", "spend", "domains");
      case "infrastructure":
        return allowed(app, "configure", "domains", "spend");
      case "tools":
        return allowed(app, "run", "tokens", "source");
      case "access":
        return allowed(app, "access", "archive");
      default:
        return true;
    }
  });
}
export const refOf = ({ appId, draftId, head }: Draft) => ({ appId, draftId, expected: head });
export const serial = (raw: unknown) => JSON.stringify(raw, null, 2) ?? "";
export const key = newClientId;
export type Client = {
  api: ApiClient;
  orgId: string;
  userId: string;
  call: <T>(action: string, input?: object, signal?: AbortSignal) => Promise<T>;
  refresh: () => Promise<void>;
};
export function useStudio(orgId: string, userId: string): Client {
  const api = useApi(),
    cache = useQueryClient();
  return useMemo(
    () => ({
      orgId,
      userId,
      api,
      call: <T>(action: string, input?: object, signal?: AbortSignal) => api.studio<T>(orgId, action, input, signal),
      refresh: () => cache.invalidateQueries({ queryKey: ["studio", orgId, userId] }),
    }),
    [orgId, userId, api, cache],
  );
}
/** Never cache a launch code, runtime, file body, key or approval preview for another account. */
export function useStudioQuery<T>(
  c: Client,
  action: string,
  input: object = {},
  options: { enabled?: boolean; poll?: number | false; staleTime?: number; revision?: string } = {},
) {
  return useQuery({
    queryKey: ["studio", c.orgId, c.userId, action, input, options.revision],
    gcTime: 0,
    staleTime: options.staleTime ?? 0,
    retry: false,
    enabled: options.enabled ?? true,
    refetchInterval: options.poll ?? false,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) => c.call<T>(action, input, signal),
  });
}
export function useJob(c: Client) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const run = useCallback(
    async (task: () => Promise<unknown>, reload = true) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      setError(undefined);
      try {
        await task();
        if (reload) await c.refresh();
      } catch (e) {
        setError(e);
        // A failed write can be our first notice of a permission or revision change.
        // Refresh context and history without ever replaying the user's operation.
        if (reload && e instanceof ApiError && [401, 403, 404, 409].includes(e.status)) await c.refresh();
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [c],
  );
  return { busy, error, run, reset: () => setError(undefined) };
}
// Follow the current revision so returning from a provider prompt never starts a second session.
export function useLivePreview(c: Client, draft: Draft | undefined, available: boolean, open: (url: string) => void) {
  const job = useJob(c);
  const cache = useQueryClient();
  const [confirmed, review] = useState<string>();
  const nonce = useRef<{ ref: string; key: string } | undefined>(undefined);
  const ready = draft?.runtime === "ready";
  const visible = !!draft && available && draft.state !== "accepted" && !!(ready || draft.editable);
  const enabled = visible && !ready;
  const input = { appId: draft?.appId, draftId: draft?.draftId, filter: draft?.head, environment: "draft" };
  const current = (page?: Page<Job>) =>
    page?.items.find((row) => row.kind === "open" && row.draftId === draft?.draftId && row.revision === draft?.head);
  const query = useQuery({
    queryKey: ["studio", c.orgId, c.userId, "jobs", input],
    enabled,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => c.call<Page<Job>>("jobs", input, signal),
    refetchInterval: (q) => {
      const state = current(q.state.data)?.state;
      if (q.state.status === "error") return false;
      return state === "approval" ? 8000 : state === "queued" || state === "working" ? 2400 : false;
    },
  });
  const last = enabled ? current(query.data) : undefined;
  const complete = last?.state === "ready" ? last.jobId : undefined;
  useEffect(() => {
    if (complete) void cache.invalidateQueries({ queryKey: ["studio", c.orgId, c.userId, "drafts"] });
  }, [complete, cache, c.orgId, c.userId]);
  const waiting = last?.state === "queued" || last?.state === "working";
  const approval = last?.state === "approval";
  const failed = last?.state === "failed" || last?.state === "blocked";
  const stamp = approval && last.estimate ? last.jobId + ":" + last.estimate : undefined;
  const reviewing = !!stamp && confirmed === stamp && !query.isError;
  const blocked = (approval && !stamp) || last?.state === "unknown" || (failed && !last.retry);
  const disabled = job.busy || waiting || blocked || (enabled && query.isPending);
  const start = () => {
    if (!draft || !visible || disabled) return;
    if (enabled && query.isError) {
      void query.refetch();
      return;
    }
    if (stamp) {
      review(stamp);
      return;
    }
    void job.run(async () => {
      if (ready) {
        const result = await c.call<{ url: string }>("live-preview", refOf(draft));
        open(result.url);
        return;
      }
      if (failed && last.retry) {
        await c.call("retry", { appId: draft.appId, id: last.jobId, expected: last.retry });
        return;
      }
      const ref = JSON.stringify(refOf(draft));
      if (nonce.current?.ref !== ref) nonce.current = { ref, key: key() };
      await c.call("work", { ...refOf(draft), kind: "open", key: nonce.current.key });
      nonce.current = undefined;
    });
  };
  const decide = (approve: boolean) => {
    if (!draft || !reviewing || !last?.estimate || job.busy) return;
    void job.run(async () => {
      await c.call("spend", { appId: draft.appId, jobId: last.jobId, approval: last.estimate, approve });
      review(undefined);
    });
  };
  const label: "retry" | "ready" | "preparingPreview" | "previewReview" | "approval" | "unknown" | "stopped" =
    enabled && query.isError
      ? "retry"
      : ready
        ? "ready"
        : waiting
          ? "preparingPreview"
          : stamp
            ? "previewReview"
            : approval
              ? "approval"
              : last?.state === "unknown"
                ? "unknown"
                : failed
                  ? "retry"
                  : "stopped";
  return {
    visible,
    disabled,
    start,
    decide,
    dismiss: () => review(undefined),
    busy: job.busy,
    error: job.error ?? (enabled ? query.error : undefined),
    reviewing: reviewing ? last : undefined,
    label,
    approval,
    failed,
    code: last?.code,
    waiting,
    blocked,
    ready,
  };
}

export async function openEmbedded(c: Client, app: RecordApp, origin: string, signal?: AbortSignal) {
  const { appId, releaseId } = app;
  const pass = await c.call<{ code: string }>(
    "launch",
    { appId, releaseId, origin: new URL(origin).origin, embedded: true },
    signal,
  );
  const h = await c.call<Handle>(
    "exchange",
    { appId, orgId: c.orgId, environment: "production", code: pass.code },
    signal,
  );
  const handle = { appId, token: h.token };
  const close = () => c.call("exit", handle).catch(() => {});
  try {
    const info = await c.call<Runtime>("runtime", handle, signal);
    if (info.releaseId !== releaseId || info.appId !== appId || signal?.aborted) throw Error("expired");
    const { bundle, ...identity } = info;
    return { handle, bundle, identity, expiresAt: h.expiresAt, close };
  } catch (e) {
    void close();
    throw e;
  }
}
export type Session = Awaited<ReturnType<typeof openEmbedded>>;
export async function getLaunchUrl(c: Client, app: RecordApp, raw: string) {
  const origin = externalOrigin(raw);
  if (!origin) throw Error("origin");
  const { code } = await c.call<{ code: string }>("launch", {
    appId: app.appId,
    releaseId: app.releaseId,
    embedded: false,
    origin,
  });
  if (!/^sla_[A-Za-z0-9_-]{32,82}$/.test(code)) throw Error("launch");
  return origin + "/_workspace/open#" + code;
}
