import { useKeepMessage } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { nextLabel } from "@agenteschat/client/lib/format";
import { Button, Dialog, DialogBody, DialogFooter, Icon, OptionLinks } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useReminderChoices } from "@/hooks/useReminderChoices";
import { useToast } from "@/lib/toast";
import { InboxReminders } from "@/pages/InboxReminders";

/** What I do with a message for myself (ADR 0332), said in a toast: saved or let go, reminded or no longer. */
export function useKeepActions() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { mutate } = useKeepMessage(org.id);
  const onError = (error: unknown) => toast.show(errorText(t, error), "error");
  const save = (messageId: string, saved: boolean) =>
    mutate(
      { messageId, saved },
      {
        onError,
        onSuccess: () =>
          toast.show(t(saved ? "savedMessages.saved" : "savedMessages.unsaved"), "success", {
            label: t("notifications.toast.undo"),
            run: () => mutate({ messageId, saved: !saved }, { onError }),
          }),
      },
    );
  const remind = (messageId: string, at: Date | null) =>
    mutate(
      { messageId, remindAt: at?.toISOString() ?? null },
      {
        onError,
        onSuccess: () =>
          toast.show(
            at
              ? t("savedMessages.reminderSet", { when: nextLabel(i18n.language, at.toISOString()) })
              : t("savedMessages.reminderGone"),
          ),
      },
    );
  return { save, remind };
}

/** When to be reminded of a message: my own times (the inbox's), another one, or no longer. */
export function RemindMeDialog({
  messageId,
  remindAt,
  close,
}: {
  messageId: string;
  /** The reminder it has now. */
  remindAt: string | null;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const choices = useReminderChoices();
  const { remind } = useKeepActions();
  const [custom, setCustom] = useState(false);
  const pick = (at: Date | null) => {
    close();
    remind(messageId, at);
  };
  if (custom) return <InboxReminders custom close={close} submit={pick} />;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("savedMessages.remindTitle")}
      description={
        remindAt
          ? t("savedMessages.reminderAt", { when: nextLabel(i18n.language, remindAt) })
          : t("savedMessages.onlyYou")
      }
    >
      <DialogBody>
        <OptionLinks
          flat
          aria-label={t("savedMessages.remindTitle")}
          options={[
            ...choices.map(({ option, date, label, time, icon }) => ({
              value: option,
              title: label,
              side: time,
              leading: <Icon name={icon} />,
              onSelect: () => pick(date),
            })),
            {
              value: "custom",
              title: t("inboxOptions.custom"),
              leading: <Icon name="calendar" />,
              onSelect: () => setCustom(true),
            },
          ]}
        />
      </DialogBody>
      <DialogFooter>
        {remindAt && (
          <Button variant="ghost" onClick={() => pick(null)}>
            {t("savedMessages.removeReminder")}
          </Button>
        )}
        <Button onClick={close}>{t("common.cancel")}</Button>
      </DialogFooter>
    </Dialog>
  );
}
