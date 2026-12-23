import { useDashboard, useDashboards, useHomeDashboard, useSaveLayout, type Widget } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, Dialog, DialogBody, DialogFooter, Field, Select, WidgetCard } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/useNow";
import { useToast } from "@/lib/toast";
import { useWidgetCardParts, widgetTitle } from "./parts";

function Preview({ widget }: { widget: Widget }) {
  const { t, i18n } = useTranslation();
  const { name, color, status, ...parts } = useWidgetCardParts(widget, { now: useNow(60_000) });
  return (
    <div className="wpin__stage">
      <WidgetCard
        title={widgetTitle(t, widget)}
        spec={widget.spec}
        status={status}
        color={color}
        size={widget.layout}
        locale={i18n.language}
        {...parts}
      />
    </div>
  );
}

export function ReuseWidget({
  orgId,
  widget,
  boardId,
  onClose,
  onAdded,
}: {
  orgId: string;
  onAdded?: () => void;
  widget?: Widget;
  boardId: string | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const save = useSaveLayout(orgId);
  const boards = useDashboards(orgId);
  const home = useHomeDashboard(orgId);
  const [picked, setPicked] = useState("");
  const [selected, setSelected] = useState("");
  const choices = [
    ...(home.data ? [{ ...home.data, title: t("dashboards.home") }] : []),
    ...(boards.data?.dashboards ?? []),
  ].filter(
    (b) =>
      b.id !== (boardId ?? home.data?.id) && b.id !== widget?.dashboardId && (widget ? b.canEdit : b.widgetCount > 0),
  );
  const other = choices.find((b) => b.id === picked) ?? choices[0];
  const sourceId = widget ? undefined : other?.id;
  const source = useDashboard(orgId, sourceId === home.data?.id ? null : sourceId);
  const targetId = widget ? other?.id : (boardId ?? home.data?.id);
  const target = useDashboard(orgId, targetId === home.data?.id ? null : targetId);
  const dest = targetId === home.data?.id ? home.data : target.data;
  const widgets =
    (sourceId === home.data?.id ? home.data : source.data)?.widgets.filter(
      (w) => w.dashboardId === sourceId && !dest?.widgets.some((d) => d.id === w.id),
    ) ?? [];
  const current = widget ?? widgets.find((w) => w.id === selected) ?? widgets[0];
  const exists = dest?.widgets.some((w) => w.id === current?.id);
  function add() {
    if (!dest?.canEdit || !current || exists || save.isPending) return;
    save.mutate(
      {
        dashboardId: dest.id,
        home: dest.kind === "home",
        widgets: [],
        placement: { action: "add", widgetId: current.id },
      },
      { onSuccess: onAdded ?? onClose, onError: (e) => toast.show(errorText(t, e, i18n.language), "error") },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !save.isPending) onClose();
      }}
      title={t(widget ? "dashboards.reuse.add" : "dashboards.reuse.existing")}
      closeLabel={t("common.close")}
      description={t("dashboards.reuse.explain")}
    >
      <DialogBody className="db-dialog__body">
        {other ? (
          <Field label={t(widget ? "dashboards.newWidget.destination" : "dashboards.reuse.source")}>
            <Select
              value={other.id}
              onValueChange={setPicked}
              options={choices.map((b) => ({ value: b.id, label: b.title }))}
            />
          </Field>
        ) : null}
        {!widget && current && (
          <Field label={t("dashboards.reuse.existing")}>
            <Select
              value={current.id}
              onValueChange={setSelected}
              options={widgets.map((w) => ({ value: w.id, label: widgetTitle(t, w) }))}
            />
          </Field>
        )}
        {exists ? (
          <p>{t("dashboards.reuse.already")}</p>
        ) : current && other ? (
          <Preview widget={current} />
        ) : (
          !boards.isLoading && !home.isLoading && !source.isFetching && <p>{t("dashboards.reuse.none")}</p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={save.isPending}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          onClick={add}
          disabled={!dest?.canEdit || !current || exists}
          loading={save.isPending}
        >
          {t("dashboards.reuse.add")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
