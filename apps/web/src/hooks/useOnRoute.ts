import { type useMatchRoute, useRouter, useRouterState } from "@tanstack/react-router";

/**
 * Whether the page is this route (as `useMatchRoute` says it), for what is mounted on every page: it draws when the
 * answer changes, where `useMatchRoute` draws its caller three times on every navigation.
 */
export function useOnRoute(route: Parameters<ReturnType<typeof useMatchRoute>>[0]): boolean {
  const router = useRouter();
  return useRouterState({ select: () => Boolean(router.matchRoute(route as Parameters<typeof router.matchRoute>[0])) });
}
