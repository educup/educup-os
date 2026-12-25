import { MAIL_BRANDS, type MailChoice, mailChoiceName } from "@agenteschat/client/lib/mail";
import { Icon } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "@/components/ConnectorIcon";

/* A mailbox's mark, drawn far from where one is connected (`MailConnect`). */

export function MailIcon({ choice, size = "md" }: { choice: MailChoice; size?: "sm" | "md" | "lg" | "line" }) {
  const { t } = useTranslation();
  if (choice === "other" && size === "line") return <Icon name="mail" size={14} />;
  if (choice === "other") {
    return (
      <span
        className={`connector-icon${size === "md" ? "" : ` connector-icon--${size}`} connector-icon--mono`}
        aria-hidden="true"
      >
        <Icon name="mail" />
      </span>
    );
  }
  return <ConnectorIcon def={MAIL_BRANDS[choice] ?? null} label={mailChoiceName(t, choice)} size={size} />;
}
