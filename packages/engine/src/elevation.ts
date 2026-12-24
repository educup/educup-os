import { elevationOnly } from "@agenteschat/adapters";

/**
 * Whether `sudo` and changes to the system follow the agent's approvals level (ADR 0053, addendum of 2026-12-15): run
 * unasked at "Never ask", wait on a card otherwise. Off on this fork until its owner decides (DIVERGENCE.md): they stay
 * refused at every level but a person's approval of that one call.
 */
export const SUDO_FOLLOWS_LEVEL: boolean = false;

/** Only privilege or the system refused this call (`elevationOnly`), and the approvals level may let it run. */
export const elevationFollowsLevel = (...readings: Parameters<typeof elevationOnly>): boolean =>
  SUDO_FOLLOWS_LEVEL && elevationOnly(...readings);
