/**
 * What the page's address names, asked by index.html before any of the app has loaded: each answer is handed to the
 * first read of that very address (`createApiClient`'s `early`), which would otherwise go out only once the app's code
 * has run, its route has loaded and the session's read is back.
 *
 * index.html keeps the list, `test/early-reads.test.ts` holds it to what the app reads as it opens.
 */
declare global {
  interface Window {
    __agentesEarly?: Map<string, Promise<Response>>;
  }
}

/** An answer nobody took by then (counted from the page's navigation) is too old for a screen that opens now. */
export const EARLY_MAX_MS = 15_000;

/** The answer already on its way for this address: once, then it is asked as ever. */
export function takeEarly(url: string): Promise<Response> | undefined {
  const answers = window.__agentesEarly;
  const answer = answers?.get(url);
  if (!answer) return undefined;
  answers?.delete(url);
  return performance.now() < EARLY_MAX_MS ? answer : undefined;
}

/** Lets go of them all. */
export function dropEarly() {
  window.__agentesEarly?.clear();
}

/**
 * Nobody signed in, or no answer: the rest were refused too, and whoever signs in next, on this same page, must read
 * their own and never one of those refusals, which would send them back to the sign-in.
 */
export function dropEarlyUnlessSignedIn(me: Promise<unknown>) {
  void me.then((person) => {
    if (!person) dropEarly();
  }, dropEarly);
}
