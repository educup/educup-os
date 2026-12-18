import { type AppNotification, useNotificationAction, useSetChatPrefs } from "@agenteschat/client";
import { defaultOptions, upcoming } from "@agenteschat/client/lib/inbox-options";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { useToast } from "@/ui";
import { dayChoices } from "../reminders/logic";
import { useWhenLabel } from "../reminders/RemindSheet";
import { pickOne } from "../shared/PickerSheet";

const pad = (n: number) => String(n).padStart(2, "0");
const numbers = (title: string, count: number, start = 0) =>
  pickOne({
    title,
    options: Array.from({ length: count }, (_, i) => ({ key: pad(i + start), label: pad(i + start) })),
  });
export function useInboxReminder() {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const action = useNotificationAction(orgId);
  const save = useSetChatPrefs(orgId);
  const when = useWhenLabel();
  const toast = useToast();
  const options = org?.chatPrefs?.snoozeOptions ?? defaultOptions;
  const error = () => toast({ title: t("noticePrefs.failed"), icon: "x" });
  const clock = async () => {
    const hour = await numbers(t("mobile.remind.hour"), 24);
    if (!hour) return;
    const minute = await numbers(t("mobile.remind.minute"), 60);
    if (minute) return `${hour}:${minute}`;
  };
  const configure = async () => {
    const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: "long" });
    const days = [
      { key: "today", label: t("inboxOptions.today") },
      { key: "tomorrow", label: t("inboxOptions.tomorrow") },
      ...Array.from({ length: 7 }, (_, i) => ({ key: String(i), label: weekday.format(new Date(2024, 0, 7 + i)) })),
    ];
    const key = await pickOne({
      title: t("inboxOptions.options"),
      options: [
        ...options.map((s, i) => ({
          key: String(i),
          label: s.startsWith("in:")
            ? t("inboxOptions.later", {
                duration: new Intl.NumberFormat(i18n.language, {
                  style: "unit",
                  unit: "minute",
                  unitDisplay: "long",
                }).format(Number(s.slice(3))),
              })
            : `${days.find((d) => s.startsWith(`${d.key}:`))?.label} ${s.slice(-5)}`,
        })),
        ...(options.length < 8 ? [{ key: "add", label: t("inboxOptions.add") }] : []),
        { key: "reset", label: t("inboxOptions.reset") },
      ],
    });
    if (!key) return;
    const put = (rows: string[]) => save.mutate({ snoozeOptions: [...new Set(rows)] }, { onError: error });
    if (key === "reset") return put(defaultOptions);
    const kind = await pickOne({
      title: t("inboxOptions.when"),
      options: [
        { key: "minutes", label: t("inboxOptions.minutes") },
        { key: "hours", label: t("inboxOptions.hours") },
        ...days,
        ...(key === "add" ? [] : [{ key: "remove", label: t("inboxOptions.remove"), destructive: true }]),
      ],
    });
    if (!kind) return;
    if (kind === "remove") return put(options.filter((_, i) => i !== Number(key)));
    const relative = kind === "minutes" || kind === "hours";
    const time = relative ? await numbers(t(`inboxOptions.${kind}`), kind === "hours" ? 72 : 120, 1) : await clock();
    if (!time) return;
    const row = relative ? `in:${Number(time) * (kind === "hours" ? 60 : 1)}` : `${kind}:${time}`;
    put(key === "add" ? [...options, row] : options.map((s, i) => (i === Number(key) ? row : s)));
  };
  return async (n: AppNotification) => {
    const times = upcoming(options);
    const key = await pickOne({
      title: t("notifications.snoozeMenu.heading"),
      options: [
        ...times.map(({ option, date }) => ({ key: option, label: when(date) })),
        { key: "custom", label: t("inboxOptions.custom") },
        { key: "options", label: t("inboxOptions.options") },
      ],
    });
    if (!key) return;
    if (key === "options") return configure();
    let date = times.find((x) => x.option === key)?.date;
    if (key === "custom") {
      const formatter = new Intl.DateTimeFormat(i18n.language, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      });
      const dates = dayChoices(new Date(), 366);
      const index = await pickOne({
        title: t("inboxOptions.when"),
        options: dates.map((d, i) => ({ key: String(i), label: formatter.format(d) })),
      });
      if (!index) return;
      const time = await clock();
      if (!time) return;
      date = dates[Number(index)];
      date?.setHours(Number(time.slice(0, 2)), Number(time.slice(-2)), 0, 0);
    }
    if (!date || +date <= Date.now() || +date - Date.now() > 365 * 86400000)
      return toast({ title: t("inboxOptions.past"), icon: "x" });
    action.mutate(
      { type: "snooze", item: n, until: date.toISOString() },
      {
        onError: error,
        onSuccess: () => toast({ title: t("mobile.remind.done"), subtitle: when(date), icon: "clock" }),
      },
    );
  };
}
