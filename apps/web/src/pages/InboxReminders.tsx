import { useSetChatPrefs } from "@agenteschat/client";
import { defaultOptions, reminderDate, upcoming } from "@agenteschat/client/lib/inbox-options";
import { Button, Dialog, DialogBody, DialogFooter, Input, Select } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

export function InboxReminders({
  custom,
  close,
  submit,
}: {
  custom: boolean;
  close: () => void;
  submit: (date: Date) => void;
}) {
  const { org } = useOrg();
  const save = useSetChatPrefs(org.id);
  const { t, i18n } = useTranslation();
  const [rows, setRows] = useState(org.chatPrefs?.snoozeOptions ?? defaultOptions);
  const [stamp, setStamp] = useState("");
  const at = new Date(stamp);
  const now = new Date();
  const valid = at > now && +at - +now <= 365 * 86400000;
  const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: "long" });
  const preview = new Intl.DateTimeFormat(i18n.language, { weekday: "short", hour: "numeric", minute: "2-digit" });
  const choices = [
    ...(["minutes", "hours", "today", "tomorrow"] as const).map((value) => ({
      value,
      label: t(`inboxOptions.${value}`),
    })),
    ...Array.from({ length: 7 }, (_, i) => ({ value: String(i), label: weekday.format(new Date(2024, 0, 7 + i)) })),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t(custom ? "inboxOptions.custom" : "inboxOptions.options")}
      description={custom ? undefined : t("inboxOptions.skip")}
    >
      <DialogBody>
        <div className="ib-option-list">
          {custom ? (
            <>
              <Input
                type="datetime-local"
                aria-label={t("inboxOptions.when")}
                value={stamp}
                onChange={(e) => setStamp(e.target.value)}
              />
              {stamp && !valid && <p role="alert">{t("inboxOptions.past")}</p>}
            </>
          ) : (
            <>
              {rows.map((row, i) => {
                const minutes = Number(row.slice(3));
                const kind = row.startsWith("in:")
                  ? minutes % 60 === 0
                    ? "hours"
                    : "minutes"
                  : row.slice(0, row.indexOf(":"));
                const change = (v: string) => setRows(rows.map((s, j) => (i === j ? v : s)));
                const date = reminderDate(row, now);
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed, controlled slots retain focus while typing.
                  <div className="ib-option" key={i}>
                    <Select
                      value={kind}
                      aria-label={t("inboxOptions.when")}
                      options={choices}
                      onValueChange={(v) =>
                        change(
                          v === "minutes"
                            ? "in:15"
                            : v === "hours"
                              ? "in:60"
                              : v + ":" + (row.startsWith("in:") ? "09:00" : row.slice(-5)),
                        )
                      }
                    />
                    {row.startsWith("in:") ? (
                      <Input
                        type="number"
                        min={1}
                        max={kind === "hours" ? 720 : 43200}
                        aria-label={t("inboxOptions.time")}
                        value={kind === "hours" ? minutes / 60 : minutes}
                        onChange={(e) => {
                          const n = e.target.valueAsNumber;
                          if (Number.isInteger(n) && n > 0 && e.target.validity.valid)
                            change("in:" + n * (kind === "hours" ? 60 : 1));
                        }}
                      />
                    ) : (
                      <Input
                        type="time"
                        aria-label={t("inboxOptions.time")}
                        value={row.slice(-5)}
                        onChange={(e) => {
                          if (e.target.value) change(kind + ":" + e.target.value);
                        }}
                      />
                    )}
                    <small>{date > now ? preview.format(date) : "—"}</small>
                    <Button
                      icon="close"
                      iconOnly
                      aria-label={t("inboxOptions.remove")}
                      variant="ghost"
                      onClick={() => setRows(rows.filter((_, j) => i !== j))}
                    />
                  </div>
                );
              })}
              <div className="ac-acts">
                <Button disabled={rows.length >= 8} onClick={() => setRows([...rows, "in:15"])}>
                  {t("inboxOptions.add")}
                </Button>
                <Button variant="ghost" onClick={() => setRows(defaultOptions)}>
                  {t("inboxOptions.reset")}
                </Button>
              </div>
              <small>
                {upcoming(rows, now)
                  .map((r) => preview.format(r.date))
                  .join(" · ")}
              </small>
            </>
          )}
          {save.isError && <p role="alert">{t("noticePrefs.failed")}</p>}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={custom && !valid}
          onClick={() => {
            if (custom) {
              if (at > new Date()) {
                close();
                submit(at);
              }
            } else save.mutate({ snoozeOptions: [...new Set(rows)] }, { onSuccess: close });
          }}
        >
          {t(custom ? "notifications.snooze" : "common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
