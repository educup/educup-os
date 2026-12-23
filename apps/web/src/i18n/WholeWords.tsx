import { useRouterState } from "@tanstack/react-router";
import { type ReactNode, Suspense, use } from "react";
import { BootSplash } from "@/components/Sky";
import { isDoor, restOfWords } from "./door";

/**
 * In a page that opened with the sign-in's words alone (`door.ts`): whatever is drawn past the sign-in waits for the
 * rest of them, with the sign-in still there meanwhile. The wait is in the drawing, never in the routes: one on the
 * root route changed which of two redirects won, and a thread's link opened its channel without the thread.
 */
export function WholeWords({ children }: { children: ReactNode }) {
  const past = useRouterState({ select: (s) => !isDoor(s.location.pathname) });
  return <Suspense fallback={<BootSplash />}>{past ? <Ready>{children}</Ready> : children}</Suspense>;
}

/** Already come, and known as such to React, which then goes on in the same drawing. */
const HERE = Object.assign(Promise.resolve(), { status: "fulfilled", value: undefined });

function Ready({ children }: { children: ReactNode }) {
  use(restOfWords() ?? HERE);
  return children;
}
