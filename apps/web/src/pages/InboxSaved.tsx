import { type NotificationActor, type SavedMessage, useSavedMessages } from "@agenteschat/client";
import { listTime, nextLabel } from "@agenteschat/client/lib/format";
import { plainLine } from "@agenteschat/client/lib/markdown";
import { mediaWord } from "@agenteschat/client/lib/media";
import { latestText } from "@agenteschat/client/lib/message-body";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { Button, EmptyState, Icon, MenuItem, MoreMenu } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { type Dir, Face, nameOf } from "@/components/NotificationParts";
import { useOrg } from "@/components/org-context";
import { RemindMeDialog, useKeepActions } from "@/components/RemindMe";
import { useTimeWords } from "@/hooks/useAgo";

/**
 * "Saved" in the inbox (ADR 0332): the messages I keep, the last kept first, also the ones I only asked to be reminded
 * of, and when. A row opens its message where it was said, to read around it and answer. `scope`: only those from one
 * source, by the inbox's own filter.
 */
export function InboxSaved({
  dir,
  channelName,
  scope,
  onClear,
}: {
  dir: Dir;
  channelName: (id: string) => string;
  scope: string;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const list = useSavedMessages(org.id, true, scope);
  const [reminding, setReminding] = useState<SavedMessage | null>(null);
  if (list.isPending) return <LoadingList count={3} />;
  if (!list.items) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  return (
    <>
      {list.items.length === 0 &&
        !list.hasNextPage &&
        (scope ? (
          <EmptyState size="panel" actions={<Button onClick={onClear}>{t("filters.clearAll")}</Button>}>
            {t("notifications.noneHere")}
          </EmptyState>
        ) : (
          <EmptyState size="panel" title={t("savedMessages.emptyTitle")}>
            {t("savedMessages.empty")}
          </EmptyState>
        ))}
      <ul className="ib-group ib-saved" aria-label={t("notifications.filter.saved")}>
        {list.items.map((m) => (
          <SavedRow key={m.messageId} m={m} dir={dir} channelName={channelName} onRemind={() => setReminding(m)} />
        ))}
      </ul>
      {list.hasNextPage && (
        <div className="nt-more-pages">
          <Button variant="ghost" size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t("notifications.more")}
          </Button>
        </div>
      )}
      {reminding && (
        <RemindMeDialog
          messageId={reminding.messageId}
          remindAt={reminding.remindAt}
          close={() => setReminding(null)}
        />
      )}
    </>
  );
}

function SavedRow({
  m,
  dir,
  channelName,
  onRemind,
}: {
  m: SavedMessage;
  dir: Dir;
  channelName: (id: string) => string;
  onRemind: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const navigate = useNavigate();
  const said = useTimeWords(listTime);
  const { save, remind } = useKeepActions();
  const author: NotificationActor | undefined = m.author.id
    ? { type: m.author.type === "agent" ? "agent" : "user", id: m.author.id }
    : undefined;
  const mine = m.author.type === "person" && m.author.id === me.user.id;
  const name = mine ? t("common.you") : nameOf(t, dir, author);
  const channel = channelName(m.channelId);
  const text = plainLine(latestText(t, m) ?? "") || (m.media ? mediaWord(t, m.media) : "");
  const href = messagePath(org.id, { id: m.messageId, channelId: m.channelId, threadId: m.threadId });
  return (
    <li className="ib-row">
      <span className="ib-row__face">
        <Face actor={author} dir={dir} className="nt-av24" />
      </span>
      <a
        className="ib-row__text ib-saved__open"
        href={href}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          void navigate({ href });
        }}
      >
        <span className="ib-row__line nt-what">
          <b>{name}</b>
          {channel && ` · #${channel}`}
        </span>
        <span className="ib-row__sub">{text || t("savedMessages.noWords")}</span>
        {m.remindAt && (
          <span className="ib-context ib-saved__when">
            <Icon name="clock" size={14} />
            {nextLabel(i18n.language, m.remindAt)}
          </span>
        )}
      </a>
      <span className="ib-row__end ib-saved__end">
        {said(m.createdAt)}
        <MoreMenu label={t("notifications.actions")}>
          <MenuItem icon="clock" onSelect={onRemind}>
            {t(m.remindAt ? "savedMessages.changeReminder" : "savedMessages.remind")}
          </MenuItem>
          {m.remindAt && (
            <MenuItem icon="close" onSelect={() => remind(m.messageId, null)}>
              {t("savedMessages.removeReminder")}
            </MenuItem>
          )}
          <MenuItem icon="bookmark" onSelect={() => save(m.messageId, !m.saved)}>
            {t(m.saved ? "savedMessages.unsave" : "savedMessages.save")}
          </MenuItem>
        </MoreMenu>
      </span>
    </li>
  );
}
