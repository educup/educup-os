/** Reloads the list this often while a question is out (a consulted agent that stops waiting sends no event). */
export const CONSULT_GROUP_POLL_MS = 10_000;

/** An opened question reloads this often while it's out: its agents' DM sends the page no events. */
export const CONSULT_CONVERSATION_POLL_MS = 4_000;
