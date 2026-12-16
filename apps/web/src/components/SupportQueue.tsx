import {
  type Summary,
  supportPart,
  supportState,
  useSupportHistory,
  useSupportInbox,
} from "@agenteschat/client/lib/support-inbox";
import { Button, EmptyState, SettingRow, SettingRows } from "@agenteschat/ui";
import { Fragment, useState } from "react";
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
      {open && <Rows key={JSON.stringify([props.orgId, props.connectionId, props.userId])} {...props} />}
    </>
  );
}
function Rows({ orgId, userId, connectionId }: Props) {
  const { t } = useTranslation();
  const [selected, select] = useState<string | null>(null);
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
  const current = rows.find((r) => r.externalId === selected && r.canReadDetail);
  if (current)
    return (
      <History row={current} orgId={orgId} userId={userId} connectionId={connectionId} back={() => select(null)} />
    );
  if (!rows.length) return <EmptyState size="inline" title={t("supportInbox.empty")} />;
  return (
    <SettingRows dialog>
      {rows.map((row) => (
        <Fragment key={row.externalId}>
          <SettingRow
            title={row.title || row.externalId}
            sub={t(supportState(row.state))}
            value={row.unread ? t("unreads.markRead") : t("messageHistory.read")}
            {...(row.unread && !receipt.isPending ? { onOpen: () => receipt.mutate(row) } : {})}
          />
          {row.canReadDetail && (
            <Button variant="ghost" onClick={() => select(row.externalId)}>
              {t("common.details")}
            </Button>
          )}
        </Fragment>
      ))}
      {query.hasNextPage && (
        <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t("threads.loadMore")}
        </Button>
      )}
    </SettingRows>
  );
}

function History({ orgId, userId, connectionId, row, back }: Props & { row: Summary; back: () => void }) {
  const { t, i18n } = useTranslation();
  const q = useSupportHistory(orgId, connectionId, userId, row);
  return (
    <>
      <Button variant="ghost" onClick={back}>
        {t("common.back")}
      </Button>
      {q.isPending ? (
        <LoadingList count={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <SettingRows dialog>
          {q.data.pages
            .flatMap((page) => page.parts)
            .map((part) => (
              <SettingRow
                key={part.id}
                title={t(supportPart(part.type))}
                value={new Date(part.createdAt).toLocaleString(i18n.language)}
                sub={part.body ?? undefined}
              />
            ))}
          {q.hasNextPage && (
            <Button loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
              {t("threads.loadMore")}
            </Button>
          )}
        </SettingRows>
      )}
    </>
  );
}
