import { and, type Database, type Executor, eq, gt, isNull } from "@agenteschat/db";
import { z } from "zod";
import { randomToken, sha256 } from "../crypto";
import { ConflictError, ForbiddenError } from "../errors";
import { access, type Caller, checkRevision, credentials, scopeOf, sha, uuid } from "./access";
import { update } from "./drafts";
import { liveDeveloper } from "./identity";
import { readManifest } from "./manifest";
import { invalid, ProviderFailure, type Recheck, type SandboxInput, type SandboxProvider } from "./providers";
import { httpsOrigin } from "./runtime";
import { checkTree, draftFor, limits } from "./source";

const secureOrigin = z
  .string()
  .max(245)
  .refine((value) => {
    try {
      return !!httpsOrigin(value);
    } catch {
      return false;
    }
  });
export const sandboxConfig = z
  .object({
    controlOrigin: secureOrigin,
    previewOrigin: secureOrigin,
    token: z.string().regex(/^[A-Za-z0-9_-]{40,128}$/),
  })
  .strict();
export type SandboxConfig = z.infer<typeof sandboxConfig>;
const response = z.object({
  code: z.number().int(),
  output: z.string().max(limits.log),
  step: z.enum(["install", "restore", "command", "typecheck", "lint", "test", "build", "collect", "dev"]).optional(),
  files: z.record(z.string(), z.string()).optional(),
  expiresAt: z.iso.datetime().optional(),
  generation: uuid.optional(),
});
const previewName = (s: Pick<SandboxInput, "orgId" | "appId" | "draftId">) =>
  "d-" + sha256(JSON.stringify(["app-preview-v1", s.orgId, s.appId, s.draftId])).slice(0, 48);
const previewOrigin = (config: SandboxConfig, id: string) =>
  "https://" + id + "." + new URL(config.previewOrigin).hostname;
const site = (u: string) => new URL(u).hostname.split(".").slice(-2).join(".");
type Run = SandboxInput & {
  key: string;
  kind: "command" | "build" | "open" | "suspend";
  warm?: string;
  argv?: string[];
  directory?: string;
};
export function sandboxProvider(
  input: SandboxConfig,
  workspace: string,
  fetcher: typeof fetch = fetch,
): SandboxProvider {
  const config = sandboxConfig.parse(input);
  if ([workspace, config.controlOrigin].some((u) => site(u) === site(config.previewOrigin)))
    throw invalid("sandbox_origin");
  async function execute(p: Run, guard: Recheck) {
    const session = previewName(p);
    const id =
      p.kind === "command" || p.kind === "build"
        ? "b-" + sha256(JSON.stringify([session, p.kind, p.key])).slice(0, 48)
        : session;
    const manifest = p.kind === "suspend" ? null : readManifest(p.files);
    const controls = manifest
      ? {
          files: p.files,
          commands: manifest.commands,
          outputDir: manifest.output,
          entry: manifest.entry,
          recipe: sha256(
            JSON.stringify([
              manifest.commands,
              manifest.output,
              manifest.entry,
              ...[
                "package.json",
                "bun.lock",
                "pnpm-lock.yaml",
                "yarn.lock",
                "package-lock.json",
                "vite.config.ts",
                "vite.config.js",
              ].map((f) => p.files[f]),
            ]),
          ),
        }
      : {};
    await guard();
    let res: Response;
    try {
      res = await fetcher(config.controlOrigin + "/v1/" + id, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + config.token },
        signal: AbortSignal.timeout((p.timeoutSeconds + 15) * 1000),
        body: JSON.stringify({
          kind: p.kind,
          warmGeneration: p.warm,
          key: p.key,
          revision: p.revision,
          seconds: p.timeoutSeconds,
          argv: p.argv,
          directory: p.directory,
          ...controls,
        }),
      });
    } catch {
      throw new ProviderFailure("unknown", "sandbox_unconfirmed");
    }
    if ([401, 403].includes(res.status)) throw new ProviderFailure("refused", "sandbox_access");
    if (res.status === 410) throw new ProviderFailure("failed", "preview_restart");
    if (res.status === 429) throw new ProviderFailure("busy", "sandbox_busy", 10000);
    if (!res.ok) throw new ProviderFailure("unknown", "sandbox_unconfirmed");
    const raw = await res.text();
    if (raw.length > limits.tree * 6 + 100000) throw invalid("sandbox_response");
    const result = response.safeParse(JSON.parse(raw));
    if (!result.success) throw invalid("sandbox_response");
    await guard();
    const value = result.data;
    if (value.code && p.kind !== "command") throw new ProviderFailure("failed", "sandbox_" + (value.step ?? "run"));
    return { session, ...value };
  }
  return {
    refreshWithinLease: true,
    async run(p, guard) {
      const { session, code, output, expiresAt, generation } = await execute(p, guard);
      if (p.kind !== "open") return { session, code, output };
      if (!generation || !expiresAt) throw invalid("sandbox_unavailable");
      return { session, code, output, expiresAt, generation, preview: previewOrigin(config, session) };
    },
    async build(p, guard) {
      const { files } = await execute({ ...p, kind: "build" }, guard);
      if (!files) throw invalid("sandbox_output");
      checkTree(files);
      return { output: files, providerVersion: "container-v1/" + p.revision };
    },
  };
}

const runtime = z.object({
  head: sha,
  expiresAt: z.iso.datetime(),
  generation: uuid,
  preview: secureOrigin,
  providerId: z.string(),
});
async function activePreview(db: Executor, actor: Caller, appId: string, draftId: string, config: SandboxConfig) {
  const a = await access(db, actor, appId);
  const draft = await draftFor(db, a, draftId);
  const parsed = runtime.safeParse(draft.runtime);
  if (
    !parsed.success ||
    !["active", "submitted", "conflict"].includes(draft.state) ||
    Date.parse(parsed.data.expiresAt) <= Date.now()
  )
    throw new ConflictError("Start this draft to get a live preview", "app_preview_unavailable");
  const data = parsed.data;
  const expected = previewName({ ...scopeOf(a.app), draftId });
  if (data.providerId !== expected || data.preview !== previewOrigin(config, expected)) throw new ForbiddenError();
  return { data, draft };
}

export async function openPreview(db: Database, actor: Caller, config: SandboxConfig, input: z.infer<typeof update>) {
  const { appId, draftId, expected } = update.parse(input);
  const { data, draft } = await activePreview(db, actor, appId, draftId, config);
  checkRevision(draft.head, expected);
  checkRevision(data.head, expected);
  const code = "slp_" + randomToken(32);
  const expiresAt = new Date(Math.min(Date.now() + 60000, Date.parse(data.expiresAt)));
  await db.insert(credentials).values({
    orgId: actor.orgId,
    appId,
    kind: "preview",
    ownerId: actor.userId,
    hash: sha256(code),
    name: "Live preview",
    rights: ["source"],
    resource: data.preview,
    expiresAt,
    binding: { draftId, generation: data.generation, principal: actor.principal?.id, stage: "launch" },
  });
  return {
    url: data.preview + "/_workspace/open#" + code,
    expiresAt: expiresAt.toISOString(),
    revision: expected,
    environment: "preview",
  };
}
const previewBinding = z.object({
  draftId: uuid,
  generation: uuid,
  principal: uuid.optional(),
  stage: z.enum(["launch", "session"]),
});
export async function previewSession(
  db: Database,
  origin: string,
  token: string,
  resolve: (orgId: string) => SandboxConfig | undefined,
) {
  if (!/^sl[vp]_[A-Za-z0-9_-]{32,82}$/.test(token)) throw new ForbiddenError();
  const hash = sha256(token);
  const predicate = and(
    eq(credentials.hash, hash),
    eq(credentials.kind, "preview"),
    eq(credentials.resource, origin),
    gt(credentials.expiresAt, new Date()),
    isNull(credentials.revokedAt),
  );
  const [pass] = await db.select().from(credentials).where(predicate);
  if (!pass?.appId) throw new ForbiddenError();
  const { orgId, appId, ownerId: userId } = pass;
  const b = previewBinding.parse(pass.binding);
  const config = resolve(orgId);
  if (!config || (b.principal && !(await liveDeveloper(db, orgId, appId, userId, b.principal))))
    throw new ForbiddenError();
  const { data, draft } = await activePreview(db, { orgId, userId }, appId, b.draftId, config);
  if (data.preview !== origin || data.generation !== b.generation) throw new ForbiddenError();
  const result = { revision: data.head, changed: draft.head !== data.head, generation: b.generation };
  if (b.stage === "session" && token.startsWith("slv_")) return { ...result, expiresAt: pass.expiresAt.toISOString() };
  if (b.stage !== "launch" || !token.startsWith("slp_")) throw new ForbiddenError();
  const accessToken = "slv_" + randomToken(32);
  const expiresAt = new Date(Math.min(Date.now() + 15 * 60000, Date.parse(data.expiresAt)));
  const [issued] = await db
    .update(credentials)
    .set({ hash: sha256(accessToken), expiresAt, binding: { ...b, stage: "session" } })
    .where(predicate)
    .returning({ id: credentials.id });
  if (!issued) throw new ForbiddenError();
  return { ...result, accessToken, expiresAt: expiresAt.toISOString() };
}
