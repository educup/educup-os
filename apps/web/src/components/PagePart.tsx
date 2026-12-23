import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { type ReactNode, Suspense, useEffect, useSyncExternalStore } from "react";
import { ErrorState } from "@/components/Loading";
import { onVersionReload, reloadIfStale, reloadingForNewVersion } from "@/lib/app-version";
import { askCodeAgain, codeFailed } from "@/lib/lazy-dialog";

/**
 * A part of a page whose code comes when it opens (a section of the settings, an agent's tab): `fallback` while it
 * comes and, where it doesn't (no connection, a deploy in between), the error with "Try again" in its place, the rest
 * of the page as it was. `part`: which one, so another one opened starts anew. A part that breaks while drawing is
 * still the whole page's crash screen, with its report.
 */
export function PagePart({ part, fallback, children }: { part: string; fallback: ReactNode; children: ReactNode }) {
  return (
    <ErrorBoundary
      resetKey={part}
      fallback={(error, again) => {
        if (!codeFailed(error)) throw error;
        return <PartFailed fallback={fallback} again={again} />;
      }}
    >
      <Suspense fallback={fallback}>{children}</Suspense>
    </ErrorBoundary>
  );
}

function PartFailed({ fallback, again }: { fallback: ReactNode; again: () => void }) {
  // The new version is on its way (`fileMissing`): still loading, as far as anyone can tell.
  const reloading = useSyncExternalStore(onVersionReload, reloadingForNewVersion);
  useEffect(() => {
    // Back on the network it comes by itself.
    const back = () => {
      askCodeAgain();
      again();
    };
    window.addEventListener("online", back);
    return () => {
      window.removeEventListener("online", back);
      // Left for another part: opened again, it is asked for again.
      askCodeAgain();
    };
  }, [again]);
  if (reloading) return fallback;
  // A file gone in a deploy is only in the new version, so that is asked first.
  const retry = async () => {
    if (await reloadIfStale()) return;
    askCodeAgain();
    again();
  };
  return <ErrorState onRetry={() => void retry()} />;
}
