import { type InboxFilter, inboxFilterKey } from "@agenteschat/client/lib/notifications";
import { Button } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import "./notifications.css";

/** The thread library is a filtered Inbox. Keep the same navigation, including on legacy deep links. */
export function InboxViews({ filter, choose }: { filter: InboxFilter; choose: (filter: InboxFilter) => void }) {
  const { t } = useTranslation();
  return (
    <nav className="ib-quick" aria-label={t("notifications.filters")}>
      {(["forYou", "following", "snoozed", "all"] as const).map((f) => (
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
