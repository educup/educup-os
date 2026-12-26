import type { Routine } from "@agenteschat/client";
import { useMailAccounts, useRoutineAction } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { toYmd } from "@agenteschat/client/lib/format";
import { hasFired, isRunning, type RoutineFix, routineChannelOf } from "@agenteschat/client/lib/routine-view";
import { onceParts, routineTitle, routineZoneNote } from "@agenteschat/client/lib/routines";
import { Button, Dialog, DialogFooter } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useActors } from "@/components/actors";
import { connectorWhen } from "@/components/ConnectorTrigger";
import { emailWhen } from "@/components/EmailTrigger";
import { useOrg } from "@/components/org-context";
import { fromApiRule, ruleSentence } from "@/lib/recurrence";
import { useToast } from "@/lib/toast";

/*
 * What other parts of the app say and do of a routine: its title, when it runs, its controls. The page itself, with its
 * editor, comes when it opens.
 */

/** A run of it is at work: working, waiting for a person or its computer, or paused near its plan's limit. */
export const isAtWork = (r: Routine) =>
  isRunning(r) || r.state === "waiting_person" || r.state === "waiting_computer" || r.state === "usage_paused";

/** A one-off that fired and whose run ended: shown muted, under "Concluídos" (while its run works, it is live). */
export const isDoneOnce = (r: Routine) => hasFired(r) && !isAtWork(r);

/** "Quando" in words, in the routine's zone (named when it isn't the device's, the zone next runs are drawn in). */
export function useWhen() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const mailboxes = useMailAccounts(org.id);
  return (r: Routine) => {
    if (r.trigger.type === "email") return emailWhen(t, r, mailboxes.data);
    if (r.trigger.type === "connector") return connectorWhen(t, r);
    if (r.trigger.type === "webhook") return t("routines.webhook.when");
    const zone = r.trigger.type === "event" ? "" : r.trigger.timezone || "UTC";
    const zoneNote = routineZoneNote(zone, i18n.language);
    if (r.trigger.type === "schedule")
      return `${
        r.trigger.rule
          ? ruleSentence(t, i18n.language, fromApiRule(r.trigger.rule, toYmd(new Date())), new Date(), false)
          : everyMinutes(t, r.trigger.cron) || r.trigger.description
      }${zoneNote}`;
    if (r.trigger.type === "once")
      return t("routines.once", { ...onceParts(i18n.language, r.trigger.at, zone), zone: zoneNote });
    return t(`routines.event.${r.trigger.event}`);
  };
}

export { routineTitle };

/** "A cada 30 minutos" for a routine every N minutes (kept as cron `*\/N * * * *`, no rule); "" otherwise. */
function everyMinutes(t: TFunction, cron: string) {
  const every = /^\*\/(\d+) \* \* \* \*$/.exec(cron.trim())?.[1] ?? (cron.trim() === "* * * * *" ? "1" : null);
  return every ? t("recurrence.s.minutely", { count: Number(every) }) : "";
}

/** Pause, resume, run, stop, the one-tap fixes and delete: one place for the toasts they say. */
/**
 * Pause, resume, run, stop, the one-tap fixes and delete: one place for the toasts they say. A pause that would end a
 * run asks first, as Stop does: render `pauseDialog` where `setActive` is offered.
 */
export function useRoutineControls(r: Routine) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actors = useActors();
  const toast = useToast();
  const action = useRoutineAction(org.id);
  const running = isAtWork(r);
  const [pausing, setPausing] = useState<{ onDone?: () => void } | null>(null);
  // Its run ended by itself meanwhile: nothing left to ask.
  if (pausing && !running) setPausing(null);
  const save = (active: boolean, onDone?: () => void) =>
    action.mutate(
      { type: "active", id: r.id, active },
      {
        onSuccess: () => {
          toast.show(
            t(active ? "routines.resumedToast" : running ? "routines.pausedRunningToast" : "routines.pausedToast"),
          );
          onDone?.();
        },
      },
    );
  return {
    action,
    setActive: (active: boolean, onDone?: () => void) =>
      !active && running ? setPausing({ onDone }) : save(active, onDone),
    pauseDialog: pausing && (
      <Dialog
        open
        onOpenChange={(open) => !open && setPausing(null)}
        title={t("routines.pauseRunningTitle", { title: routineTitle(r) })}
        description={t("routines.pauseRunningBody")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setPausing(null)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            onClick={() => {
              setPausing(null);
              save(false, pausing.onDone);
            }}
          >
            {t("routines.pause")}
          </Button>
        </DialogFooter>
      </Dialog>
    ),
    run: () => action.mutate({ type: "run", id: r.id }),
    stop: () =>
      action.mutate(
        { type: "stop", id: r.id },
        {
          onSuccess: () =>
            toast.show(t(r.state === "usage_paused" ? "routines.usagePause.canceledToast" : "routines.stoppedToast")),
        },
      ),
    continueUsage: () =>
      action.mutate(
        { type: "continueUsage", id: r.id },
        {
          onSuccess: (saved) =>
            (saved as Routine).state !== "usage_paused" && toast.show(t("routines.usagePause.continuedToast")),
          onError: (error) => toast.show(errorText(t, error), "error"),
        },
      ),
    fix: (fix: RoutineFix) => {
      const channelId = routineChannelOf(r.target);
      if (fix === "add_agent" && channelId)
        action.mutate(
          { type: "addAgent", id: r.id, agentId: r.agentId, channelId },
          {
            onSuccess: () =>
              toast.show(t("routines.fix.addedToast", { name: actors.name({ type: "agent", id: r.agentId }) })),
          },
        );
      else if (fix === "take_over")
        action.mutate({ type: "takeOver", id: r.id }, { onSuccess: () => toast.show(t("routines.fix.takenToast")) });
      else
        action.mutate(
          { type: "active", id: r.id, active: true },
          { onSuccess: () => toast.show(t("routines.resumedToast")) },
        );
    },
  };
}
