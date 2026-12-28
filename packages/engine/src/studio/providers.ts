import type { KeyWrapper } from "@agenteschat/adapters";
import type { Database } from "@agenteschat/db";
import type { App, Files, Job, Scope } from "./access";

export class ProviderFailure extends Error {
  lastApplied?: string;
  constructor(
    readonly kind: "unconfigured" | "refused" | "conflict" | "busy" | "unknown" | "invalid" | "failed" | "waiting",
    readonly reason: string,
    readonly retryAfterMs?: number,
  ) {
    super(reason);
  }
}
export const missingProvider = (name: string) => new ProviderFailure("unconfigured", name + "_setup");
export const invalid = (reason: string) => new ProviderFailure("invalid", reason);
export const checkProvider = <T>(value: T | null | undefined, name: string): T => {
  if (!value) throw missingProvider(name);
  return value;
};
export interface RepoTarget {
  installationId: string;
  repository: string;
  branch: string;
  repoId?: string;
}
export interface RepoRef extends RepoTarget {
  repoId: string;
  gitSha: string;
}
export type RepoSnapshot = RepoRef & { files: Files; protected: boolean; actions: boolean | null; private: boolean };
export interface PreviousVersion {
  sha: string;
  files: Files;
}
export interface SourceProvider {
  installations(db: Database, orgId: string): Promise<{ id: string; owner: string }[]>;
  connect(db: Database, orgId: string, target: RepoTarget): Promise<RepoSnapshot>;
  provision(
    db: Database,
    a: Scope,
    installationId: string,
    owner: string,
    identity: string,
    files: Files,
    guard: Recheck,
  ): Promise<RepoRef>;
  browse(
    db: Database,
    a: Scope,
    target: RepoTarget,
    page: number,
  ): Promise<{ branches: Branch[]; pulls: Pull[]; next: number | null }>;
  integrate(
    db: Database,
    a: Scope,
    target: RepoRef,
    files: Files,
    digest: string,
    guard: Recheck,
  ): Promise<{ gitSha: string; pull?: number; pending: boolean; link?: string }>;
  exportHistory(db: Database, a: Scope, target: RepoRef): Promise<Buffer>;
}
export interface Branch {
  name: string;
  sha: string;
  protected: boolean;
}
export interface Pull {
  number: number;
  head: string;
  base: string;
  link: string;
  draft: boolean;
  sha: string;
}
export type Recheck = () => Promise<void>;
export type Environment = "draft" | "production";
export interface SandboxInput extends Scope {
  draftId: string;
  revision: string;
  files: Files;
  timeoutSeconds: number;
}
export interface SandboxResult {
  session: string;
  code: number;
  output: string;
  spentCents?: number;
  diagnostic?: string;
  preview?: string;
  generation?: string;
  expiresAt?: string;
}
export interface SandboxProvider {
  /** The adapter refuses a cold start or lease extension when a generation is supplied. */
  refreshWithinLease?: boolean;
  run(
    input: SandboxInput & {
      key: string;
      kind: "command" | "open" | "suspend";
      warm?: string;
      argv?: string[];
      directory?: string;
    },
    guard: Recheck,
  ): Promise<SandboxResult>;
  build(
    input: SandboxInput & { key: string },
    guard: Recheck,
  ): Promise<{ output: Files; providerVersion: string; spentCents?: number }>;
}
export type DataGrant = {
  collection: string;
  teams: string[];
  permission: "run" | "records" | "team" | "decide";
  handler: "list" | "get" | "create" | "update" | "delete" | "decide";
  phase: "read" | "check" | "commit";
  receipt?: string;
};
export type DataRequest = {
  projectId: string;
  subject: string;
  releaseId: string;
  grant: DataGrant;
  payload: Record<string, unknown>;
};
export interface DatabaseProvider {
  invoke?(s: Scope, target: import("./expressions").EdgeInput): Promise<Record<string, unknown>>;
  file?(
    s: Scope,
    target: import("./storage").FileTarget,
    op: import("./storage").FileOperation,
  ): Promise<Record<string, unknown>>;
  operation?(scope: Scope, input: DataRequest): Promise<Record<string, unknown>>;
  provision(
    a: Scope,
    job: Pick<Job, "id" | "attempts" | "request" | "result">,
    guard: Recheck,
  ): Promise<{ projectId: string; region: string; spentCents?: number }>;
  test(
    input: SandboxInput & { key: string; projectId: string; previous: Files; canStart?: boolean },
    guard: Recheck,
  ): Promise<{ passed: true; proof: string; spentCents?: number }>;
  promote(
    s: Scope,
    input: { projectId: string; files: Files; previous: Files; releaseKey: string; restore: boolean },
    guard: Recheck,
  ): Promise<{
    compatible: true;
    functions?: import("./expressions").EdgeReceipt;
    lastApplied?: string;
    spentCents?: number;
  }>;
}
export type PublishedArtifact = { files: Files; digest: string; manifest: Record<string, unknown> };
export interface HostingProvider {
  verifySource?(git: RepoRef, guard: Recheck, canStart: boolean): Promise<string>;

  deploy(
    s: Scope,
    input: PublishedArtifact & {
      key: string;
      previous?: string;
      restore?: string;
      audience: App["audience"];
      git?: RepoRef;
    },
    guard: Recheck,
  ): Promise<{ verified: true; deployment: string; origin: string; digest: string; spentCents?: number }>;
  domain(
    s: Scope,
    input: {
      action: "verify" | "connect" | "detach";
      hostname: string;
      challenge: string;
      providerId?: string;
      deployment?: string;
    },
    guard: Recheck,
  ): Promise<{
    state: "pending" | "certificate" | "active" | "detached" | "failed";
    providerId?: string;
    target: string;
  }>;
}
export type Rates = { backend: number; sandbox: number; domain: number; build: number; deploy: number };
/** Host ceilings only restrict workspace policy. A profile cannot grant a budget or choose a repository. */
export interface HostLimits {
  monthlyLimitCents?: number;
  internalOnly?: boolean;
}
export interface Providers extends HostLimits {
  summaryModel?: string;
  regions?: string[];
  previewConfig?: import("./sandbox").SandboxConfig;
  keyWrappers?: KeyWrapper[];
  dns?: { txt: (host: string) => Promise<string[]>; cname: (host: string) => Promise<string[]> };
  source?: SourceProvider;
  sandbox?: SandboxProvider;
  hosting?: HostingProvider;
  database?: DatabaseProvider;
  rates: Rates;
  publicUrl: string;
  serviceOrigin?: string;
}
export const zeroRates: Rates = { backend: 0, sandbox: 0, domain: 0, build: 0, deploy: 0 };
export const noProviders: Providers = { publicUrl: "", rates: zeroRates };
export function availability(p: Providers) {
  return {
    github: !!p.source,
    ...(p.internalOnly ? { internalOnly: true } : {}),
    deployments: !!p.hosting,
    isolatedDevelopment: !!p.sandbox,
    managedData: !!p.database,
    preview: p.sandbox ? "live" : "static",
    defaultFramework: p.sandbox && !p.rates.build ? ("vite" as const) : ("static" as const),
    serviceOrigin: p.serviceOrigin ?? null,
    rates: p.rates,
    regions: p.regions ?? [],
  };
}
