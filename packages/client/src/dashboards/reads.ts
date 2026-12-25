import { queryOptions } from "@tanstack/react-query";
import type { ApiClient } from "../api/client";
import { keys } from "../api/keys";

/** The boards' queries, also for what asks ahead of their pages. */
export const dashboardListQuery = (api: ApiClient, orgId: string) =>
  queryOptions({ queryKey: keys.dashboardList(orgId), queryFn: () => api.dashboards.list(orgId), staleTime: 30_000 });
export const dashboardQuery = (api: ApiClient, orgId: string, dashboardId: string) =>
  queryOptions({
    queryKey: keys.dashboard(orgId, dashboardId),
    queryFn: () => api.dashboards.get(orgId, dashboardId),
    staleTime: 30_000,
  });
