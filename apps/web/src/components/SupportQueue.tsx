import { supportState, useSupportInbox } from "@agenteschat/client/lib/support-inbox";
import { Button, EmptyState, SettingRow, SettingRows } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";

type Props = { orgId: string; userId: string; connectionId: string };
export function SupportQueue(props: Props) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <>
      <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("unreads.conversations")}
      </Button>
      {open && <Rows {...props} />}
    </>
  );
}
function Rows({ orgId, userId, connectionId }: Props) {
  const { t } = useTranslation();
  const { rows, query, receipt } = useSupportInbox(orgId, connectionId, userId);
  if (query.isPending) return <LoadingList count={3} />;
  if (query.isError || receipt.isError)
    return (
      <ErrorState
        error={query.error ?? receipt.error}
        onRetry={() => {
          receipt.reset();
          void query.refetch();
        }}
      />
    );
  if (!rows.length) return <EmptyState size="inline" title={t("supportInbox.empty")} />;
  return (
    <SettingRows dialog>
      {rows.map((row) => (
        <SettingRow
          key={row.externalId}
          title={row.title || row.externalId}
          sub={t(supportState(row.state))}
          value={row.unread ? t("unreads.markRead") : t("messageHistory.read")}
          {...(row.unread && !receipt.isPending ? { onOpen: () => receipt.mutate(row) } : {})}
        />
      ))}
      {query.hasNextPage && (
        <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t("threads.loadMore")}
        </Button>
      )}
    </SettingRows>
  );
}
