import { parseAppAddress } from "@agenteschat/client/lib/studio-link";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Main } from "@/components/Main";

const Apps = lazy(() => import("@/components/studio/Apps"));
export const Route = createFileRoute("/org/$orgId/apps")({
  validateSearch: parseAppAddress,
  component: function Applications() {
    const search = Route.useSearch(),
      navigate = Route.useNavigate();
    return (
      <Main>
        <Suspense fallback={<div role="status" aria-busy="true" />}>
          <Apps search={search} go={(search, replace = false) => void navigate({ search, replace })} />
        </Suspense>
      </Main>
    );
  },
});
