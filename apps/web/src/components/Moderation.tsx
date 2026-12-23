import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt } from "@agenteschat/client/lib/format";
import {
  Button,
  Card,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Locked,
  SettingRow,
  Textarea,
} from "@agenteschat/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useDay } from "@/hooks/useAgo";
import type { MenuEntry } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { ErrorState, LoadingList } from "./Loading";
import { useOrg } from "./org-context";

export type SafetyAction =
  | { kind: "reportUser" | "block" | "unblock"; userId: string; name: string }
  | { kind: "reportMessage"; messageId: string };
const blockKey = (orgId: string, viewer: string) => ["org", orgId, "moderation", viewer, "blocks"] as const;

// Only the open card reads the block list. Its trigger owns the dialog so closing the popover doesn't dismiss it.
export function useSafetyMenu(userId: string, name: string, open: (action: SafetyAction) => void): MenuEntry[] {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const api = useApi();
  const blocks = useQuery({
    queryKey: blockKey(org.id, me.user.id),
    queryFn: () => api.moderation.blocks(org.id),
    enabled: userId !== me.user.id,
    staleTime: 30000,
    refetchOnMount: true,
  });
  if (userId === me.user.id) return [];
  const kind = blocks.data?.includes(userId) ? "unblock" : "block";
  return [
    { kind: "separator" },
    {
      kind: "item",
      id: "report-user",
      label: t("moderation.reportUser"),
      icon: "alert",
      run: () => open({ kind: "reportUser", userId, name }),
    },
    {
      kind: "item",
      id: "block-user",
      label: t(kind === "block" ? "moderation.block" : "moderation.unblock"),
      disabled: blocks.isPending || blocks.isError,
      run: () => open({ kind, userId, name }),
    },
  ];
}

export function SafetyDialog({ action, close }: { action: SafetyAction; close: () => void }) {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const toast = useToast();
  const api = useApi();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const report = action.kind === "reportUser" || action.kind === "reportMessage";
  const save = useMutation({
    meta: { silent: true },
    mutationFn: async () => {
      if (action.kind === "reportMessage")
        await api.moderation.report(org.id, { messageId: action.messageId, reason: reason.trim() });
      else if (action.kind === "reportUser")
        await api.moderation.report(org.id, { userId: action.userId, reason: reason.trim() });
      else await api.moderation.block(org.id, action.userId, action.kind === "block");
    },
    onSuccess: () => {
      if (report) toast.show(t("moderation.sent"));
      else void qc.invalidateQueries({ queryKey: blockKey(org.id, me.user.id) });
      close();
    },
  });
  const title = t(`moderation.${action.kind}`);
  return (
    <Dialog
      open
      title={title}
      size="sm"
      closeLabel={t("common.close")}
      onOpenChange={(o) => !o && !save.isPending && close()}
    >
      <DialogBody>
        <Locked when={save.isPending}>
          <div className="stack-4">
            {"name" in action && <b>{action.name}</b>}
            {report ? (
              <>
                <Field label={t("moderation.reason")}>
                  <Textarea maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
                </Field>
                <span className="small muted">{t("moderation.contact")}</span>
              </>
            ) : action.kind === "block" ? (
              <p>{t("moderation.blockHint")}</p>
            ) : null}
          </div>
        </Locked>
      </DialogBody>
      <DialogFooter note={save.isError ? errorText(t, save.error) : undefined}>
        <Button disabled={save.isPending} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          variant={action.kind === "block" ? "danger" : "primary"}
          disabled={report && !reason.trim()}
          loading={save.isPending}
          onClick={() => save.mutate()}
        >
          {report ? t("moderation.send") : title}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

export function ModerationRow() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <SettingRow title={t("moderation.title")}>
      <Button size="sm" type="button" onClick={() => setOpen(true)}>
        {t("moderation.reports")}
      </Button>
      {open && <Queue close={() => setOpen(false)} />}
    </SettingRow>
  );
}

type Decision = { id: string; kind: "dismiss" | "delete" | "suspend" | "restore"; name: string };
function Queue({ close }: { close: () => void }) {
  const { org, me } = useOrg();
  const { t, i18n } = useTranslation();
  const api = useApi();
  const [decision, setDecision] = useState<Decision | null>(null);
  const list = useQuery({
    queryKey: ["org", org.id, "moderation", me.user.id, "queue"],
    queryFn: () => api.moderation.queue(org.id),
    gcTime: 0,
  });
  const change = useMutation({
    meta: { silent: true },
    mutationFn: async (d: Decision) => {
      if (d.kind === "restore") await api.moderation.restore(org.id, d.id);
      else await api.moderation.resolve(org.id, d.id, d.kind);
    },
    onSuccess: async () => {
      setDecision(null);
      await list.refetch();
    },
  });
  const choose = (d: Decision) => {
    change.reset();
    if (d.kind === "dismiss") change.mutate(d);
    else setDecision(d);
  };
  const day = useDay();
  const data = list.data;
  return (
    <Dialog
      open
      title={t("moderation.title")}
      closeLabel={t("common.close")}
      onOpenChange={(o) => !o && !change.isPending && close()}
    >
      <DialogBody>
        {list.isPending ? (
          <LoadingList />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : (
          data && (
            <Locked when={change.isPending}>
              <div className="stack-4" style={{ overflowWrap: "anywhere" }}>
                {!data.reports.length && !data.suspended.length && <EmptyState title={t("moderation.empty")} />}
                {!!data.reports.length && <h3>{t("moderation.reports")}</h3>}
                {data.reports.map((r) => (
                  <Card key={r.id}>
                    <div className="stack-4">
                      <b>
                        {t("moderation.target")} {r.targetName}
                      </b>
                      <span className="small muted">
                        {t("moderation.reportedBy")} {r.reporterName}{" "}
                        <time dateTime={r.createdAt}>{clockAt(i18n.language, r.createdAt, day)}</time>
                      </span>
                      <p>{r.reason}</p>
                      {r.body && <blockquote dir="auto">{r.body}</blockquote>}
                      <div className="row" style={{ gap: "var(--space-2)", flexWrap: "wrap" }}>
                        <Button
                          size="sm"
                          loading={
                            change.isPending && change.variables.id === r.id && change.variables.kind === "dismiss"
                          }
                          onClick={() => choose({ kind: "dismiss", id: r.id, name: r.targetName })}
                        >
                          {t("moderation.dismiss")}
                        </Button>
                        {r.canDelete && r.messageId && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => choose({ kind: "delete", id: r.id, name: r.targetName })}
                          >
                            {t("moderation.delete")}
                          </Button>
                        )}
                        {r.canSuspend && r.userId && r.userId !== me.user.id && (
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => choose({ kind: "suspend", id: r.id, name: r.targetName })}
                          >
                            {t("moderation.suspend")}
                          </Button>
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
                {!!data.suspended.length && <h3>{t("moderation.suspended")}</h3>}
                {data.suspended.map((s) => (
                  <SettingRow key={s.userId} title={s.name}>
                    <Button size="sm" onClick={() => choose({ kind: "restore", id: s.userId, name: s.name })}>
                      {t("moderation.restore")}
                    </Button>
                  </SettingRow>
                ))}
              </div>
            </Locked>
          )
        )}
        {change.isError && !decision && <p role="alert">{errorText(t, change.error)}</p>}
      </DialogBody>
      {decision && (
        <Dialog
          open
          size="sm"
          title={t(`moderation.${decision.kind}`)}
          closeLabel={t("common.close")}
          onOpenChange={(o) => !o && !change.isPending && setDecision(null)}
        >
          <DialogBody>
            <b>{decision.name}</b>
            <p>
              {t(
                decision.kind === "restore"
                  ? "moderation.confirmRestore"
                  : decision.kind === "delete"
                    ? "moderation.confirmDelete"
                    : "moderation.confirmSuspend",
              )}
            </p>
          </DialogBody>
          <DialogFooter note={change.isError ? errorText(t, change.error) : undefined}>
            <Button
              disabled={change.isPending}
              onClick={() => {
                change.reset();
                setDecision(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button
              variant={decision.kind === "restore" ? "primary" : "danger"}
              loading={change.isPending}
              onClick={() => change.mutate(decision)}
            >
              {t(`moderation.${decision.kind}`)}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </Dialog>
  );
}
