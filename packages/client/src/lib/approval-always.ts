import type { Approval, ApprovalsLevel } from "../api/types";

/**
 * A plan ask: an agent whose plan doesn't answer someone asks the plan's owner to let it (`answer_with_plan`). Mirror:
 * `PLAN_ANSWER_TOOL` in packages/engine ai-accounts/reply.ts.
 */
export const PLAN_ANSWER_TOOL = "answer_with_plan";

/**
 * A waiting request as its agent's new approvals level leaves "Aprovar sempre", the way the server reads it
 * (`alwaysOffOf`, ADR 0273 addendum of 2026-12-16): off with `level` once the agent always asks, a rule then covering
 * nothing, and on again when it no longer does. Only a request offered it when it asked moves: one asked with none
 * keeps the reason it was given, and one off for another reason keeps that one, which the server says first.
 * `level` undefined: its agent's level didn't change.
 */
export function alwaysOffAtLevel<
  A extends Pick<Approval, "status" | "canDecide" | "approveAlways" | "approveAlwaysOff">,
>(a: A, level: ApprovalsLevel | undefined): A {
  if (!level || a.status !== "pending" || !a.canDecide || !a.approveAlways) return a;
  const off =
    level === "always" ? (a.approveAlwaysOff ?? "level") : a.approveAlwaysOff === "level" ? null : a.approveAlwaysOff;
  return off === a.approveAlwaysOff ? a : { ...a, approveAlwaysOff: off };
}
