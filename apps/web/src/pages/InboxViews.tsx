import { type InboxFilter, inboxFilterKey } from "@agenteschat/client/lib/notifications";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import "./notifications.css";

/** Inbox tabs. The thread library has its own views. */
export function InboxViews({ filter, choose }: { filter: InboxFilter; choose: (filter: InboxFilter) => void }) {
  const { t } = useTranslation();
  return (
    <nav className="ib-quick" aria-label={t("notifications.filters")}>
      {(["forYou", "following", "snoozed", "saved", "all"] as const).map((f) => (
        <Button
          key={f}
          variant={filter === f ? "default" : "ghost"}
          size="sm"
          aria-pressed={filter === f}
          onClick={() => choose(f)}
        >
          {t(inboxFilterKey(f))}
        </Button>
      ))}
    </nav>
  );
}
