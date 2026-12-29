import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { LoadingList } from "@/components/Loading";
import { Main } from "@/components/Main";
import { usePageTitle } from "@/lib/page-title";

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
    const { t } = useTranslation();
    usePageTitle([t("supportInbox.title")]);
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const go = useCallback(
      (value: typeof search, replace = false) => void navigate({ search: value, replace }),
      [navigate],
    );
    return (
      <Main>
        <Suspense fallback={<LoadingList count={7} />}>
          <SupportDesk search={search} go={go} />
        </Suspense>
      </Main>
    );
  },
});
