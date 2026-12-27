import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Main } from "@/components/Main";

const SupportDesk = lazy(async () => ({ default: (await import("@/components/support/SupportDesk")).SupportDesk }));

const key = (value: unknown) =>
  typeof value === "string" && /^[a-zA-Z0-9_:-]{1,140}$/.test(value) ? value : undefined;

export const Route = createFileRoute("/org/$orgId/support")({
  validateSearch: (search: Record<string, unknown>): { account?: string; case?: string; settings?: 1 } => ({
    account: key(search.account),
    case:
      typeof search.case === "number" && Number.isSafeInteger(search.case) && search.case >= 0
        ? String(search.case)
        : key(search.case),
    settings: Number(search.settings) === 1 ? 1 : undefined,
  }),
  component: function SupportRoute() {
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <Main>
        <Suspense fallback={<div role="status" aria-busy="true" />}>
          <SupportDesk search={search} go={(search, replace = false) => void navigate({ search, replace })} />
        </Suspense>
      </Main>
    );
  },
});
