import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { prefetchMissions } from "@/lib/prefetch-pages";
import { MissionsPage } from "@/pages/MissionsPage";

/** The agents' missions (ADR 0029); `?channel=` opens on one conversation's. */
export const Route = createFileRoute("/org/$orgId/missions")({
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === "string" && search.channel ? { channel: search.channel } : {},
  loader: (route) => prefetchMissions(route),
  component: function Missions() {
    const { channel } = Route.useSearch();
    return (
      <Main>
        <MissionsPage key={channel ?? ""} initialChannel={channel} />
      </Main>
    );
  },
});
