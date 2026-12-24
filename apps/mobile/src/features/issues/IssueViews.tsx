import {
  type IssuesView,
  type NamedIssuesView,
  useIssueViewAction,
  useIssueViews,
  useKeepIssueView,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  discarded,
  ISSUE_VIEW_NAME_MAX,
  isViewChanged,
  MY_VIEW,
  openViewId,
  viewsOf,
} from "@agenteschat/client/lib/issue-views";
import type { IssuesViewChange } from "@agenteschat/client/lib/issues-view";
import { can } from "@agenteschat/client/lib/permissions";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedList, GroupedRow, IconButton, useToast } from "@/ui";
import { confirmAction } from "../settings/parts";
import { useOrgId } from "../shared/hooks";
import { type PickOption, pickOne, showActionSheet } from "../shared/PickerSheet";
import { PromptForm } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { PropChip } from "./parts";

/** In the views' sheet: makes one instead of opening it. */
const NEW = "new";

/**
 * The named views of Tasks here (ADR 0333), the web's tabs: which one is open in the project picked (the last one
 * opened there on any device, until another is chosen on this screen) and how it looks at the tasks. None open: the
 * phone's own screen, as the person leaves it.
 */
export function useTaskViews(project: string) {
  const orgId = useOrgId();
  const views = useIssueViews(orgId);
  const keep = useKeepIssueView(orgId);
  const { mutate } = useIssueViewAction(orgId);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const tabs = viewsOf(views.data ?? [], project);
  const openId = openViewId(tabs, chosen[project]);
  // Held from the first answer on: a view opened on another device doesn't change this screen under the person.
  const known = views.isSuccess && chosen[project] === undefined;
  useEffect(() => {
    if (known) setChosen((c) => ({ ...c, [project]: openId }));
  }, [known, project, openId]);
  const current = tabs.find((v) => v.id === openId) ?? null;
  return {
    project,
    tabs,
    openId,
    current,
    loading: views.isLoading,
    open: (id: string) => {
      setChosen((c) => ({ ...c, [project]: id }));
      mutate({ type: "open", projectId: project || null, viewId: id === MY_VIEW ? null : id });
    },
    change: (change: IssuesViewChange) => {
      if (current) keep(current.id, change);
    },
  };
}

/**
 * The screen's chips on one row, wrapping. First the view that is open, which opens the sheet of all of them and
 * "New view"; with a named one, its ⋯ and, with something changed on it, "Save changes" and "Discard" under the row.
 */
export function TaskViewRow({
  at,
  look,
  children,
}: {
  /** Null: nowhere to keep views (the tasks with no project), the chips alone. */
  at: ReturnType<typeof useTaskViews> | null;
  /** What is on screen, for a new view. */
  look: IssuesView;
  /** The screen's other chips, after the view's. */
  children: ReactNode;
}) {
  return at ? (
    <TaskViewChips at={at} look={look}>
      {children}
    </TaskViewChips>
  ) : (
    <View style={styles.row}>{children}</View>
  );
}

function TaskViewChips({
  at,
  look,
  children,
}: {
  at: ReturnType<typeof useTaskViews>;
  look: IssuesView;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const sheet = useSheet();
  const toast = useToast();
  const action = useIssueViewAction(orgId);
  const { tabs, current, project } = at;
  const posts = can(org, "post");
  const changes = Boolean(current && (posts || current.private));
  const failed = (e: unknown) => toast({ title: errorText(t, e), icon: "x" });

  const askNew = () => {
    let own = !posts;
    sheet.open(
      <PromptForm
        title={t("issues.views.new")}
        placeholder={t("rolesPage.name")}
        submitLabel={t("common.save")}
        limit={{ max: ISSUE_VIEW_NAME_MAX }}
        onSubmit={async (name) => {
          try {
            const made = await action.mutateAsync({
              type: "create",
              name,
              private: own,
              projectId: project || null,
              view: look,
            });
            sheet.close();
            if (made) at.open(made.id);
          } catch (e) {
            failed(e);
          }
        }}
      >
        <OnlyMe locked={!posts} onChange={(on) => (own = on)} />
      </PromptForm>,
    );
  };
  const askName = (view: NamedIssuesView) =>
    sheet.open(
      <PromptForm
        title={t("issues.columns.rename")}
        placeholder={t("rolesPage.name")}
        submitLabel={t("common.save")}
        initial={view.name}
        limit={{ max: ISSUE_VIEW_NAME_MAX }}
        onSubmit={(name) => {
          sheet.close();
          if (name !== view.name) action.mutate({ type: "update", viewId: view.id, name }, { onError: failed });
        }}
      />,
    );
  const askDelete = (view: NamedIssuesView) =>
    confirmAction({
      title: t("rolesPage.deleteTitle", { name: view.name }),
      text: t("common.cantUndo"),
      action: t("routines.delete"),
      cancel: t("common.cancel"),
      onConfirm: () => {
        at.open(MY_VIEW);
        action.mutate({ type: "delete", viewId: view.id }, { onError: failed });
      },
    });
  const pick = async () => {
    const option = (v: NamedIssuesView): PickOption => ({
      key: v.id,
      label: v.name,
      ...(v.private ? { leading: { kind: "icon", name: "lock" }, value: t("agentHubWeb.onlyYou") } : {}),
      ...(isViewChanged(v) ? { sub: t("agentHubWeb.pendingChanges") } : {}),
    });
    const id = await pickOne({
      title: t("issues.display.title"),
      value: current?.id ?? MY_VIEW,
      options: [
        { key: MY_VIEW, label: t("issues.views.own") },
        ...tabs.map(option),
        { key: NEW, label: t("issues.views.new"), leading: { kind: "icon", name: "plus" } },
      ],
    });
    if (id === NEW) askNew();
    else if (id) at.open(id);
  };
  return (
    <>
      <View style={styles.row}>
        <PropChip
          label={t("issues.display.title")}
          value={current?.name ?? t("issues.views.own")}
          icon={current?.private ? "lock" : "list"}
          onPress={() => void pick()}
        />
        {current && changes ? (
          <IconButton
            small
            icon="more"
            label={t("issues.sprints.options", { name: current.name })}
            onPress={() =>
              showActionSheet(current.name, [
                { label: t("issues.columns.rename"), icon: "pen", onPress: () => askName(current) },
                {
                  label: t("routines.delete"),
                  icon: "trash",
                  destructive: true,
                  onPress: () => askDelete(current),
                },
              ])
            }
          />
        ) : null}
        {children}
      </View>
      {current && isViewChanged(current) ? (
        <View style={styles.row}>
          {changes ? (
            <Button
              variant="primary"
              size="sm"
              label={t("agent.saveChanges")}
              onPress={() =>
                action.mutate({ type: "update", viewId: current.id, view: current.mine }, { onError: failed })
              }
            />
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            label={t("common.discard")}
            onPress={() =>
              action.mutate({ type: "keep", viewId: current.id, view: discarded(current) }, { onError: failed })
            }
          />
        </View>
      ) : null}
    </>
  );
}

/** Whose the new view is: the workspace's, or only this person's. Who may not write tasks makes only their own. */
function OnlyMe({ locked, onChange }: { locked: boolean; onChange: (on: boolean) => void }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(locked);
  return (
    <GroupedList>
      <GroupedRow
        label={t("agentHubWeb.onlyYou")}
        toggle={on}
        disabled={locked}
        onPress={() => {
          setOn(!on);
          onChange(!on);
        }}
      />
    </GroupedList>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
});
