import { type ApiClient, type LiveLoadedState, loadLiveState } from "@agenteschat/client";

/** How long a content asked ahead is still the file's: past it, the page asks for it as it stands. */
const FRESH_MS = 10_000;
const ahead = new Map<string, { at: number; state: Promise<LiveLoadedState> }>();
/** `userId`: who asked. Someone else signed in on this page meanwhile gets an answer of their own, or a refusal. */
const keyOf = (userId: string, orgId: string, fileId: string) => `${userId}/${orgId}/${fileId}`;

/**
 * Asks for a live file's content ahead of its page (`prefetchFile`), beside the page's code. The room takes it once
 * (`takeLiveState`) and its socket catches up from there, so what others wrote meanwhile is never missed. A refusal is
 * silent: the page asks again and says it.
 */
export function askLiveState(api: ApiClient, userId: string, orgId: string, fileId: string, now = Date.now()) {
  for (const [key, kept] of ahead) if (now - kept.at >= FRESH_MS) ahead.delete(key);
  const key = keyOf(userId, orgId, fileId);
  if (ahead.has(key)) return;
  const state = loadLiveState(api.live, orgId, fileId);
  ahead.set(key, { at: now, state });
  state.catch(() => ahead.delete(key));
}

/** The content asked ahead, once and while it is fresh; else asked for now. */
export function takeLiveState(api: ApiClient, userId: string, orgId: string, fileId: string, now = Date.now()) {
  const key = keyOf(userId, orgId, fileId);
  const kept = ahead.get(key);
  ahead.delete(key);
  const ask = () => loadLiveState(api.live, orgId, fileId);
  return kept && now - kept.at < FRESH_MS ? kept.state.catch(ask) : ask();
}
