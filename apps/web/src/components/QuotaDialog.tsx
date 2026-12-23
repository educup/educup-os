import { useQuota } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { quotaMeterText, quotaSourceTitle } from "@agenteschat/client/lib/quota";
import { Button, Dialog, DialogBody, DialogFooter, Meter } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";
import { useToast } from "@/lib/toast";
import "./quota.css";

/**
 * "Usage limits" of an external agent or an integration app (ADR 0281 and 0251 addenda of 2026-12-14): what it used
 * of each rate limit, per credential, and when each window resets, read every 15 seconds while open without taking
 * anything. "Reset quota" asks first, then starts every window of this agent or app again from zero (audited).
 * Opened from its row's menu by whoever manages it; the server checks that again.
 */
export function QuotaDialog({
  kind,
  id,
  name,
  onClose,
}: {
  kind: "externalAgent" | "integrationApp";
  id: string;
  name: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { read, reset } = useQuota(org.id, kind, id);
  const [confirming, setConfirming] = useState(false);
  const now = Math.max(useNow(60_000), read.dataUpdatedAt);
  return (
    <Dialog
      open
      size="sm"
      title={confirming ? t("quota.resetTitle", { name }) : t("quota.title", { name })}
      description={confirming ? t("quota.resetText") : t("quota.intro")}
      closeLabel={t("common.close")}
      onOpenChange={(o) => !o && !reset.isPending && onClose()}
    >
      {!confirming && (
        <DialogBody>
          {read.isLoading ? (
            <LoadingList count={2} />
          ) : read.isError && !read.data ? (
            <ErrorState error={read.error} onRetry={() => void read.refetch()} />
          ) : (
            <div className="quota-sources">
              {(read.data ?? []).map((source) => {
                const title = quotaSourceTitle(t, source);
                return (
                  <section key={source.id ?? source.kind} className="quota-source" aria-label={title ?? name}>
                    {title && <h3 className="quota-source__title">{title}</h3>}
                    <ul className="quota-meters">
                      {source.meters.map((m) => {
                        const text = quotaMeterText(t, i18n.language, m, now);
                        return (
                          <li key={`${m.what}:${m.window}`} className="quota-meter" data-limited={m.limited}>
                            <span className="quota-meter__name">{text.name}</span>
                            <span className="quota-meter__amount">{text.amount}</span>
                            <span className="quota-meter__bar">
                              <Meter value={m.used} max={m.limit} label={text.name} size="sm" />
                            </span>
                            <span className="quota-meter__when">
                              {m.limited ? `${t("quota.limited")} · ${text.resets}` : text.resets}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </DialogBody>
      )}
      <DialogFooter>
        {confirming ? (
          <>
            <Button onClick={() => setConfirming(false)} disabled={reset.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              loading={reset.isPending}
              disabled={reset.isPending}
              onClick={() =>
                reset.mutate(undefined, {
                  onSuccess: () => {
                    setConfirming(false);
                    toast.show(t("quota.resetDone", { name }));
                  },
                  onError: (err: unknown) => toast.show(errorText(t, err)),
                })
              }
            >
              {t("quota.reset")}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{t("common.close")}</Button>
            <Button variant="danger" icon="refresh" disabled={!read.data} onClick={() => setConfirming(true)}>
              {t("quota.reset")}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}
