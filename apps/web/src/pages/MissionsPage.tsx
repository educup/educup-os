import { useChannels, useMissionList } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { Button, FilterBar, FilterChip, PageHeader, SearchField, Toolbar } from "@agenteschat/ui";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActorFilterOptions, useFilterCopy } from "@/components/filters";
import { NewMissionDialog } from "@/components/missions/MissionDialogs";
import { MissionsTab } from "@/components/missions/MissionList";
import { useOrg } from "@/components/org-context";
import { usePageTitle } from "@/lib/page-title";

/**
 * The agents' missions (ADR 0029): long work of one agent in a thread of its own, the active ones first, with a search
 * and filters by conversation and agent. With no mission anywhere, the empty state alone holds the way to start one.
 */
export function MissionsPage({ initialChannel }: { initialChannel?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  usePageTitle([t("missions.title")]);
  const channels = useChannels(org.id);
  const copy = useFilterCopy();
  const agentOptions = useActorFilterOptions().filter((o) => o.value.startsWith("agent:"));
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const [channel, setChannel] = useState<string[]>(initialChannel ? [initialChannel] : []);
  const [agent, setAgent] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const agentId = agent[0]?.slice("agent:".length);
  // The server's rule. With none yet, the empty state holds the button (the same two lists it reads, unfiltered).
  const opens = can(org, "post") && can(org, "assign_work");
  const open = useMissionList(org.id, { status: "open" });
  const closed = useMissionList(org.id, { status: "closed" });
  const none = open.data?.missions.length === 0 && closed.data?.missions.length === 0;
  const clear = () => {
    setQ("");
    setChannel([]);
    setAgent([]);
  };
  return (
    <div className="page page--list">
      <PageHeader
        title={t("missions.title")}
        meta={t("missions.subtitle")}
        actions={
          opens &&
          !none && (
            <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
              {t("missions.new.open")}
            </Button>
          )
        }
      />
      <Toolbar
        search={
          <SearchField
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onClear={() => setQ("")}
            clearLabel={copy.clearSearch}
            placeholder={t("missions.search")}
            aria-label={t("missions.search")}
          />
        }
      >
        <FilterBar
          label={t("issues.filters")}
          clearText={copy.clearAll}
          onClear={clear}
          filters={[
            {
              key: "channel",
              active: channel.length > 0,
              node: (
                <FilterChip
                  label={t("threads.filterChannel")}
                  icon="channel"
                  options={(channels.data ?? [])
                    .filter((c) => c.isMember)
                    .map((c) => ({ value: c.id, label: `#${c.name}` }))}
                  value={channel}
                  onChange={(v) => setChannel(v.slice(-1))}
                  valueText={(o) => o.label}
                  clearLabel={copy.clearOf(t("threads.filterChannel"))}
                  searchLabel={copy.searchLabel}
                  searchPlaceholder={copy.searchPlaceholder}
                  noResults={copy.noResults}
                />
              ),
            },
            {
              key: "agent",
              active: agent.length > 0,
              node: (
                <FilterChip
                  label={t("threads.filterAgent")}
                  icon="agent"
                  options={agentOptions}
                  value={agent}
                  onChange={(v) => setAgent(v.slice(-1))}
                  valueText={(o) => o.label}
                  clearLabel={copy.clearOf(t("threads.filterAgent"))}
                  searchLabel={copy.searchLabel}
                  searchPlaceholder={copy.searchPlaceholder}
                  noResults={copy.noResults}
                />
              ),
            },
          ]}
        />
      </Toolbar>
      <MissionsTab
        filters={{ q: query, ...(agentId ? { agentId } : {}), ...(channel[0] ? { channelId: channel[0] } : {}) }}
        onNew={() => setCreating(true)}
        onClear={clear}
      />
      {creating && (
        <NewMissionDialog
          open={creating}
          onOpenChange={setCreating}
          initialChannelId={channel[0]}
          initialAgentId={agentId}
        />
      )}
    </div>
  );
}
