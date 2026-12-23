import { checkAppVersion } from "./app-version";
import { inDesktopApp } from "./desktop";

/** The service worker's word that the page it opened is older than the server's (public/sw.js). */
export const PAGE_OLD_MESSAGE = "agentes.page.old";

/**
 * The service worker that opens the app from the page this browser kept when the network takes long to answer, or there
 * is none (public/sw.js). Not in the desktop app, whose window loads the site its own way. A version older than the
 * server's says so as any open tab's does after a deploy (`checkAppVersion`).
 */
export function startPageWorker() {
  if (!import.meta.env.PROD || !window.isSecureContext || !("serviceWorker" in navigator) || inDesktopApp()) return;
  const worker = navigator.serviceWorker;
  worker.addEventListener("message", (event) => {
    if ((event.data as { type?: unknown } | null)?.type === PAGE_OLD_MESSAGE) void checkAppVersion();
  });
  const register = () => void worker.register("/sw.js", { scope: "/" }).catch(() => {});
  // Once the page has loaded: the first visit has better things to ask for.
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
