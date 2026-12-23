import type { ChannelOverviewRow } from "@agenteschat/client";
import { useArchiveChannel, useChannelOverview, useUnarchiveChannel, useUpdateChannel } from "@agenteschat/client";
import {
  CHANNEL_OVERVIEW_FILTERS,
  CHANNEL_OVERVIEW_KINDS,
  type ChannelOverviewFilters,
  type ChannelOverviewKind,
  channelOverviewActions,
  channelOverviewCounts,
  channelOverviewFacts,
  channelOverviewFiltered,
  channelOverviewKind,
  filterChannelOverview,
} from "@agenteschat/client/lib/channel-overview";
import { errorText } from "@agenteschat/client/lib/errors";
import { useForumSave } from "@agenteschat/client/lib/forum";
import {
  Button,
  Card,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  type IconName,
  Input,
  Locked,
  MenuItem,
  MenuRadioGroup,
  MenuSeparator,
  MenuSub,
  MoreMenu,
  SearchField,
  Select,
  SettingRow,
  SettingRows,
  Textarea,
  Toolbar,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SettingsHeadActions } from "@/components/SettingsHead";
import { askChannel, NEW_CHANNEL_EVENT } from "@/components/sidebar-state";
import { useTimeWords } from "@/hooks/useAgo";
import { useToast } from "@/lib/toast";
import "./channels.css";

const KIND_ICON: Record<ChannelOverviewKind, IconName> = {
  chat: "channel",
  forum: "list",
  alerts: "bell",
  voice: "volume",
};
const kindLabel = (kind: ChannelOverviewKind) =>
  kind === "voice" ? ("channelsAdmin.types.voice" as const) : (`forum.${kind}` as const);

type Asking = { kind: "edit" | "public" | "private" | "archive"; channel: ChannelOverviewRow };

/**
 * Settings › Channels (ADR 0309), for who manages channels: every channel of the workspace with its type, who can
 * join, who is in it, the apps that read it, its sector and last activity, searchable and filtered. A private channel
 * the reader isn't in shows its name and settings alone (the server leaves the rest out). Each action is the one the
 * channel's own page has, through the same route and check: name and topic, who can join and archiving here; its
 * layout through the forum's settings; opening it, its members and an alerts channel's rules on its page.
 */
export function ChannelsSection({ openChannel }: { openChannel: (channelId: string) => Promise<void> | void }) {
  const { t } = useTranslation();
  const facts = useTimeWords(channelOverviewFacts);
  const { org } = useOrg();
  const toast = useToast();
  const overview = useChannelOverview(org.id);
  const archive = useArchiveChannel(org.id);
  const unarchive = useUnarchiveChannel(org.id);
  const [filters, setFilters] = useState<ChannelOverviewFilters>(CHANNEL_OVERVIEW_FILTERS);
  const [asking, setAsking] = useState<Asking | null>(null);
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");
  const head = (
    <SettingsHeadActions>
      <Button variant="primary" icon="plus" onClick={() => window.dispatchEvent(new Event(NEW_CHANNEL_EVENT))}>
        {t("channelsAdmin.new")}
      </Button>
    </SettingsHeadActions>
  );
  if (!overview.data) {
    return (
      <>
        {head}
        {overview.isError ? (
          <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
        ) : (
          <LoadingList count={4} trailing />
        )}
      </>
    );
  }
  const rows = overview.data;
  const shown = filterChannelOverview(rows, filters);
  const counts = channelOverviewCounts(rows);
  // Opens the channel; an ask (its members' add flow, an alerts channel's rules) waits for its page in the sidebar's
  // state, so this section never loads the page's code (ADR 0309).
  const goTo = (c: ChannelOverviewRow, ask?: "add" | "rules") => {
    if (ask) askChannel(c.id, ask);
    void openChannel(c.id);
  };
  const restore = (c: ChannelOverviewRow) =>
    unarchive.mutate(c.id, {
      onSuccess: () => toast.show(t("channel.restored", { channel: c.name })),
      onError: failed,
    });

  return (
    <>
      {head}
      <Toolbar
        label={t("channelsAdmin.list")}
        search={
          <SearchField
            size="sm"
            aria-label={t("channelsAdmin.search")}
            placeholder={t("channelsAdmin.search")}
            value={filters.query}
            onChange={(e) => setFilters({ ...filters, query: e.target.value })}
            onClear={() => setFilters({ ...filters, query: "" })}
            clearLabel={t("filters.clearSearch")}
          />
        }
      >
        <Select
          size="sm"
          aria-label={t("channelsAdmin.type")}
          value={filters.kind}
          onValueChange={(kind) =>
            setFilters({ ...filters, kind: CHANNEL_OVERVIEW_KINDS.find((k) => k === kind) ?? "all" })
          }
          options={[
            { value: "all", label: t("channelsAdmin.anyType") },
            ...CHANNEL_OVERVIEW_KINDS.map((k) => ({ value: k, label: t(kindLabel(k)) })),
          ]}
        />
        <Select
          size="sm"
          aria-label={t("channelsAdmin.visibility")}
          value={filters.visibility}
          onValueChange={(v) => setFilters({ ...filters, visibility: v === "public" || v === "private" ? v : "all" })}
          options={[
            { value: "all", label: t("channelsAdmin.anyVisibility") },
            { value: "public", label: t("channel.visibilityPublic") },
            { value: "private", label: t("channel.visibilityPrivate") },
          ]}
        />
        <Select
          size="sm"
          aria-label={t("channelsAdmin.state")}
          value={filters.state}
          onValueChange={(v) => setFilters({ ...filters, state: v === "archived" || v === "all" ? v : "active" })}
          options={[
            { value: "active", label: `${t("channelsAdmin.states.active")} (${counts.active})` },
            { value: "archived", label: `${t("channelsAdmin.states.archived")} (${counts.archived})` },
            { value: "all", label: t("channelsAdmin.states.all") },
          ]}
        />
      </Toolbar>
      {shown.length === 0 ? (
        <EmptyState
          size="panel"
          icon="channel"
          title={t("channelsAdmin.emptyTitle")}
          actions={
            channelOverviewFiltered(filters) && (
              <Button onClick={() => setFilters(CHANNEL_OVERVIEW_FILTERS)}>{t("channelsAdmin.clear")}</Button>
            )
          }
        >
          {t("channelsAdmin.empty")}
        </EmptyState>
      ) : (
        <Card aria-label={t("channelsAdmin.list")}>
          <SettingRows>
            {shown.map((c) => {
              const kind = channelOverviewKind(c);
              return (
                <SettingRow
                  key={c.id}
                  id={`channel-row-${c.id}`}
                  title={`#${c.name}`}
                  sub={
                    <>
                      {c.topic && <span className="channels-admin__topic">{c.topic}</span>}
                      <span>{facts(c)}</span>
                    </>
                  }
                  value={
                    <span className="channels-admin__chips">
                      <Chip icon={KIND_ICON[kind]}>{t(kindLabel(kind))}</Chip>
                      {c.visibility === "private" && <Chip icon="lock">{t("channel.visibilityPrivate")}</Chip>}
                      {c.archivedAt && <Chip tone="waiting">{t("channelsAdmin.states.archived")}</Chip>}
                    </span>
                  }
                >
                  <RowMenu
                    channel={c}
                    onAsk={(kind) => setAsking({ kind, channel: c })}
                    onOpen={() => goTo(c)}
                    onMembers={() => goTo(c, "add")}
                    onRules={() => goTo(c, "rules")}
                    onRestore={() => restore(c)}
                    failed={failed}
                  />
                </SettingRow>
              );
            })}
          </SettingRows>
        </Card>
      )}
      <p className="page__note">{t("channelsAdmin.privacyNote")}</p>
      {asking?.kind === "edit" && <EditDialog channel={asking.channel} close={() => setAsking(null)} />}
      {(asking?.kind === "public" || asking?.kind === "private") && (
        <VisibilityDialog channel={asking.channel} to={asking.kind} close={() => setAsking(null)} />
      )}
      <Dialog
        open={asking?.kind === "archive"}
        onOpenChange={(o) => !o && !archive.isPending && setAsking(null)}
        title={t("channelsAdmin.archiveTitle", { name: asking?.channel.name ?? "" })}
        description={t("channelsAdmin.archiveText")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setAsking(null)} disabled={archive.isPending}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={archive.isPending}
            disabled={archive.isPending}
            onClick={() => {
              const c = asking?.channel;
              if (!c) return;
              archive.mutate(c.id, {
                onSuccess: () => {
                  setAsking(null);
                  toast.show(t("channel.archived", { channel: c.name }));
                },
                onError: failed,
              });
            }}
          >
            {t("channel.archive")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/** A row's ⋯: what `channelOverviewActions` offers for it, each through its own route. */
function RowMenu({
  channel: c,
  onAsk,
  onOpen,
  onMembers,
  onRules,
  onRestore,
  failed,
}: {
  channel: ChannelOverviewRow;
  onAsk: (kind: Asking["kind"]) => void;
  onOpen: () => void;
  onMembers: () => void;
  onRules: () => void;
  onRestore: () => void;
  failed: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const layout = useForumSave(org.id, c.id);
  const actions = channelOverviewActions(c);
  const has = (a: (typeof actions)[number]) => actions.includes(a);
  return (
    <MoreMenu label={t("channelsAdmin.actions", { name: c.name })}>
      {has("open") && (
        <MenuItem icon="arrowRight" onSelect={onOpen}>
          {t("channelsAdmin.open")}
        </MenuItem>
      )}
      {has("edit") && (
        <MenuItem icon="edit" onSelect={() => onAsk("edit")}>
          {t("channelsAdmin.edit")}
        </MenuItem>
      )}
      {has("layout") && (
        <MenuSub icon="list" label={t("channelsAdmin.layout")}>
          <MenuRadioGroup
            label={t("forum.layout")}
            value={c.layout}
            onValueChange={(v) => {
              const next = v === "forum" || v === "alerts" ? v : "chat";
              if (next === c.layout) return;
              layout.mutate(
                { layout: next },
                { onSuccess: () => toast.show(t("channelsAdmin.saved", { name: c.name })), onError: failed },
              );
            }}
            options={(["chat", "forum", "alerts"] as const).map((v) => ({ value: v, label: t(`forum.${v}`) }))}
          />
        </MenuSub>
      )}
      {has("visibility") && (
        <MenuItem
          icon={c.visibility === "private" ? "globe" : "lock"}
          onSelect={() => onAsk(c.visibility === "private" ? "public" : "private")}
        >
          {t(c.visibility === "private" ? "channelsAdmin.makePublic" : "channelsAdmin.makePrivate")}
        </MenuItem>
      )}
      {has("members") && (
        <MenuItem icon="personAdd" onSelect={onMembers}>
          {t("channelsAdmin.members")}
        </MenuItem>
      )}
      {has("alertRules") && (
        <MenuItem icon="bell" onSelect={onRules}>
          {t("alerts.settings")}
        </MenuItem>
      )}
      {has("unarchive") && (
        <MenuItem icon="undo" onSelect={onRestore}>
          {t("channel.restore")}
        </MenuItem>
      )}
      {has("archive") && (
        <>
          <MenuSeparator />
          <MenuItem icon="archiveBox" danger onSelect={() => onAsk("archive")}>
            {t("channel.archive")}
          </MenuItem>
        </>
      )}
    </MoreMenu>
  );
}

/** Name and topic, saved together through the channel's own `PATCH`. #general keeps its name. */
function EditDialog({ channel: c, close }: { channel: ChannelOverviewRow; close: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const update = useUpdateChannel(org.id, c.id);
  const general = c.name === "general";
  const [name, setName] = useState(c.name);
  const [topic, setTopic] = useState(c.topic);
  const changed = (!general && name.trim() !== c.name) || topic.trim() !== c.topic;
  const save = () =>
    update.mutate(
      { ...(!general && name.trim() !== c.name ? { name: name.trim() } : {}), topic: topic.trim() },
      {
        onSuccess: (saved) => {
          close();
          toast.show(t("channelsAdmin.saved", { name: saved.name }));
        },
      },
    );
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !update.isPending && close()}
      title={t("channelsAdmin.editTitle", { name: c.name })}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <Locked when={update.isPending}>
          <Field
            label={t("channel.nameLabel")}
            hint={
              general
                ? { name: t("common.about", { label: t("channel.nameLabel") }), text: t("channelsAdmin.generalName") }
                : undefined
            }
            error={update.error ? errorText(t, update.error) : undefined}
          >
            <Input value={name} disabled={general} onChange={(e) => setName(e.target.value.toLowerCase())} />
          </Field>
          <Field label={t("channel.topicLabel")}>
            <Textarea
              value={topic}
              rows={3}
              maxLength={500}
              placeholder={t("channel.topicPlaceholder")}
              onChange={(e) => setTopic(e.target.value)}
            />
          </Field>
        </Locked>
      </DialogBody>
      <DialogFooter>
        <Button onClick={close} disabled={update.isPending}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          loading={update.isPending}
          disabled={!changed || !name.trim() || update.isPending}
          onClick={save}
        >
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Who can join, asked first: going public opens the history to the workspace, going private hides it from them. */
function VisibilityDialog({
  channel: c,
  to,
  close,
}: {
  channel: ChannelOverviewRow;
  to: "public" | "private";
  close: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const update = useUpdateChannel(org.id, c.id);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !update.isPending && close()}
      title={t(to === "public" ? "channelsAdmin.publicTitle" : "channelsAdmin.privateTitle", { name: c.name })}
      description={t(to === "public" ? "channelsAdmin.publicText" : "channelsAdmin.privateText")}
      closeLabel={t("common.close")}
      size="sm"
    >
      {update.error && (
        <DialogBody>
          <p role="alert">{errorText(t, update.error)}</p>
        </DialogBody>
      )}
      <DialogFooter>
        <Button onClick={close} disabled={update.isPending}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          loading={update.isPending}
          disabled={update.isPending}
          onClick={() =>
            update.mutate(
              { visibility: to },
              {
                onSuccess: () => {
                  close();
                  toast.show(t("channelsAdmin.saved", { name: c.name }));
                },
              },
            )
          }
        >
          {t(to === "public" ? "channelsAdmin.makePublic" : "channelsAdmin.makePrivate")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
