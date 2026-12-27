import {
  type Summary,
  supportPart,
  supportState,
  useSupportHistory,
  useSupportInbox,
} from "@agenteschat/client/lib/support-inbox";
import { Fragment, useState } from "react";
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
      {open && <Rows key={JSON.stringify([props.orgId, props.connectionId, props.userId])} {...props} />}
    </>
  );
}
function Rows({ orgId, userId, connectionId }: Props) {
  const { t } = useTranslation();
  const [selected, select] = useState<string | null>(null);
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
  const current = rows.find((r) => r.externalId === selected && r.canReadDetail);
  if (current)
    return (
      <History row={current} orgId={orgId} userId={userId} connectionId={connectionId} back={() => select(null)} />
    );
  if (!rows.length) return <EmptyState size="inline" title={t("supportInbox.empty")} />;
  return (
    <GroupedList>
      {rows.map((row) => (
        <Fragment key={row.externalId}>
          <GroupedRow
            label={row.title || row.externalId}
            sub={t(supportState(row.state))}
            value={row.unread ? t("unreads.markRead") : t("messageHistory.read")}
            {...(row.unread && !receipt.isPending ? { onPress: () => receipt.mutate(row) } : {})}
          />
          {row.canReadDetail ? <GroupedRow label={t("common.details")} onPress={() => select(row.externalId)} /> : null}
        </Fragment>
      ))}
      {query.hasNextPage ? (
        <GroupedRow label={t("threads.loadMore")} onPress={() => void query.fetchNextPage()} />
      ) : null}
    </GroupedList>
  );
}

function History({ orgId, userId, connectionId, row, back }: Props & { row: Summary; back: () => void }) {
  const { t, i18n } = useTranslation();
  const q = useSupportHistory(orgId, connectionId, userId, row);
  return (
    <>
      <Button variant="secondary" label={t("common.back")} onPress={back} />
      {q.isPending ? (
        <SkeletonList rows={3} />
      ) : q.isError ? (
        <LoadFailed onRetry={() => void q.refetch()} />
      ) : (
        <GroupedList>
          {q.data.pages
            .flatMap((page) => page.parts)
            .map((part) => (
              <GroupedRow
                key={part.id}
                label={t(supportPart(part.type))}
                value={new Date(part.createdAt).toLocaleString(i18n.language)}
                sub={part.body ?? undefined}
              />
            ))}
          {q.hasNextPage ? <GroupedRow label={t("threads.loadMore")} onPress={() => void q.fetchNextPage()} /> : null}
        </GroupedList>
      )}
    </>
  );
}
