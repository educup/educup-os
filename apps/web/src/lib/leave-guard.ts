import { useEffect } from "react";
import { holdReload } from "./app-version";

let holding = 0;
const ask = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * Something here goes with the page if it closes now (a file on its way up, a recording that waits for the connection):
 * the browser asks before closing it, and a new version waits to load. Returns the release.
 */
export function holdPage(): () => void {
  if (holding++ === 0) window.addEventListener("beforeunload", ask);
  const release = holdReload();
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    release();
    if (--holding === 0) window.removeEventListener("beforeunload", ask);
  };
}

/** `holdPage` while `active`. */
export function useLeaveGuard(active: boolean) {
  useEffect(() => (active ? holdPage() : undefined), [active]);
}
