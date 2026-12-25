import { parseAmount } from "./text";

// Apart from new-agent.ts: every face and the agent's address read these, and its roles needn't come with the first load.

/** The look a draft starts with (before a role is picked). */
export const BLANK_LOOK = { color: "sky", eyes: "round", accessory: "none" } as const;

/** Empty = the workspace default (null); otherwise a positive amount, or invalid. */
export function readBudget(text: string): { amount: number | null; invalid: boolean } {
  if (text.trim() === "") return { amount: null, invalid: false };
  const amount = parseAmount(text);
  return { amount, invalid: !(amount > 0) };
}
