import { useTranslation } from "react-i18next";
import { Spans } from "../chat/MessageSpans";
import { hasInboxFormatting, inboxInline } from "./inbox-reply";

export function InboxText({ children }: { children: string }) {
  const { t } = useTranslation();
  return hasInboxFormatting(children) ? (
    <Spans inline={inboxInline(children, (count) => t("mobile.table.rows", { count }))} />
  ) : (
    children
  );
}
