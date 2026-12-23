import type { Message } from "@agenteschat/client";
import { BoundedMap } from "@agenteschat/ui";

/** Words this long are more than a few screens: building and laying them all out holds the page for its first frame. */
export const LONG_LANDING_CHARS = 8000;
/** A message drawn this long after its event didn't just land: its conversation was opened, maybe at its end. */
const LANDING_MS = 2000;

const landed = new BoundedMap<string, number>(50);

/** A long message came live (`message.created`): drawn now, it is built in parts, its first screens first. */
export function noteLanding(message: Pick<Message, "id" | "body">, now = Date.now()) {
  if (message.body.length >= LONG_LANDING_CHARS) landed.set(message.id, now);
}

/** Whether this message came live a moment ago. */
export const isLanding = (messageId: string, now = Date.now()) => now - (landed.get(messageId) ?? 0) < LANDING_MS;
