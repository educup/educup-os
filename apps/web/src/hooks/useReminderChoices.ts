import { dateFormat, formatTime } from "@agenteschat/client/lib/format";
import { upcoming } from "@agenteschat/client/lib/inbox-options";
import type { IconName } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";

export interface ReminderChoice {
  option: string;
  date: Date;
  label: string;
  /** Its time of day, quiet beside the label. */
  time: string;
  icon: IconName;
}

/** The person's own reminder times still ahead, in words. They are offered from the time it is now, however long a menu waited. */
export function useReminderChoices(): ReminderChoice[] {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const now = useNow(60_000);
  const label = (option: string, date: Date) => {
    if (option === "in:60") return t("notifications.snoozeMenu.hour");
    if (option === "tomorrow:09:00") return t("notifications.snoozeMenu.tomorrow");
    if (option === "1:09:00") return t("notifications.snoozeMenu.nextWeek");
    if (option.startsWith("in:")) {
      const min = Number(option.slice(3));
      const duration = new Intl.NumberFormat(i18n.language, {
        style: "unit",
        unit: min % 60 ? "minute" : "hour",
        unitDisplay: "long",
      }).format(min % 60 ? min : min / 60);
      return t("inboxOptions.later", { duration });
    }
    if (option.startsWith("today")) return t("inboxOptions.today");
    if (option.startsWith("tomorrow")) return t("inboxOptions.tomorrow");
    return dateFormat(i18n.language, { weekday: "short" }).format(date);
  };
  return upcoming(org.chatPrefs?.snoozeOptions, new Date(now)).map(({ option, date }) => ({
    option,
    date,
    label: label(option, date),
    time: formatTime(i18n.language, date.toISOString()),
    icon: option.startsWith("in:") ? "clock" : "calendar",
  }));
}
