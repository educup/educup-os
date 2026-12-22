/**
 * T3 Code's own link to a thread, `t3-thread://v2/<environment>/<thread>`, as its agent writes it (ADR 0294). No system
 * knows that scheme: `app` is the address the T3 Code app opens on a computer, `web` the one its phone app opens, or
 * the browser where it isn't installed. Only a thread: never a query, which could write a prompt there.
 */
const THREAD = /^t3-thread:\/\/v2\/([\w%:.~-]+)\/([\w%:.~-]+)$/;
const WEB = "https://app.t3.codes/threads/";

export function t3Thread(href: string): { app: string; web: string } | null {
  const [, environment, thread] = THREAD.exec(href) ?? [];
  if (!environment || !thread) return null;
  const path = `${encodeURIComponent(environment)}/${encodeURIComponent(thread)}`;
  return { app: `t3code://threads/${path}`, web: WEB + path };
}

/** A thread's page, which the phone hands to the T3 Code app. */
export const isT3ThreadPage = (href: string) => href.startsWith(WEB);
