import { supportState, useSupportInbox } from "@agenteschat/client/lib/support-inbox";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, EmptyState, GroupedList, GroupedRow, SkeletonList } from "@/ui";
import { LoadFailed } from "../shared/FirstUse";

type Props = { orgId: string; userId: string; connectionId: string };
export function SupportQueue(props: Props) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  return (
    <>
      <Button variant="secondary" label={t("unreads.conversations")} onPress={() => setOpen(!open)} />
      {open && <Rows {...props} />}
    </>
  );
}
function Rows({ orgId, userId, connectionId }: Props) {
  const { t } = useTranslation();
  const { rows, query, receipt } = useSupportInbox(orgId, connectionId, userId);
  if (query.isPending) return <SkeletonList rows={3} />;
  if (query.isError || receipt.isError)
    return (
      <LoadFailed
        onRetry={() => {
          receipt.reset();
          void query.refetch();
        }}
      />
    );
  if (!rows.length) return <EmptyState size="inline" title={t("supportInbox.empty")} />;
  return (
    <GroupedList>
      {rows.map((row) => (
        <GroupedRow
          key={row.externalId}
          label={row.title || row.externalId}
          sub={t(supportState(row.state))}
          value={row.unread ? t("unreads.markRead") : t("messageHistory.read")}
          {...(row.unread && !receipt.isPending ? { onPress: () => receipt.mutate(row) } : {})}
        />
      ))}
      {query.hasNextPage ? (
        <GroupedRow label={t("threads.loadMore")} onPress={() => void query.fetchNextPage()} />
      ) : null}
    </GroupedList>
  );
}
