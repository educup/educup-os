import { z } from "zod";
import { sha256 } from "../crypto";
import { type InstallationContextV1, sameInstallation } from "../installation-context";
import { canonicalJson } from "../tools/json-schema";

// Only the trusted host supplies identities, target, deadline and binding. A view never approves a request.
const id = z.string().min(1);
const actionSchema = z.strictObject({
  binding: z.strictObject({
    version: z.literal(1),
    orgId: id,
    installationId: id,
    connectionId: id,
    resource: id,
    audience: id,
    revision: id,
  }),
  operatorId: id,
  assistantId: id.nullable(),
  tool: id,
  destination: id,
  arguments: z.record(z.string(), z.json()),
  expiresAt: z.number().int().positive(),
});
export type PanelAction = z.infer<typeof actionSchema>;
type Authority = {
  now(): number;
  resolve(action: PanelAction): Promise<InstallationContextV1 | null>;
  // The approval store must verify the human decision, policy, expiry and digest and commit its one-time claim atomically.
  claim(id: string, digest: string): Promise<{ reviewerId: string } | null>;
};
export function panelActionDigest(action: PanelAction) {
  return sha256(canonicalJson(actionSchema.parse(action)));
}

// This adapter has no writer. Its caller may dispatch only the returned snapshot, never the original input.
// A cancelled or revoked claim stays spent even if no effect has been attempted.
export async function claimPanelAction(
  host: Authority,
  approvalId: string,
  requested: PanelAction,
  signal?: AbortSignal,
) {
  const action = actionSchema.parse(requested);
  const check = async () => {
    signal?.throwIfAborted();
    const current = await host.resolve(structuredClone(action));
    signal?.throwIfAborted();
    if (!current || !sameInstallation(action.binding, current) || host.now() >= action.expiresAt)
      throw new Error("Action unavailable");
  };
  await check();
  const decision = await host.claim(id.parse(approvalId), panelActionDigest(action));
  if (!decision?.reviewerId) throw new Error("Action unavailable");
  await check();
  return { action, reviewerId: decision.reviewerId };
}
