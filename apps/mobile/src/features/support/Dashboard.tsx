import {
  columns,
  type DashboardData,
  periods,
  type Stat,
  sortPeople,
  useDashboard,
} from "@agenteschat/client/lib/support-dashboard";
import type { Queue } from "@agenteschat/client/lib/support-desk";
import { statusName } from "@agenteschat/client/lib/support-service";
import { useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { Button, GroupedList, GroupedRow, Segmented, SkeletonList, Text, useFontScale } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { Heading, join, Notice, Stack, useLabels } from "./common";

function Metrics({ items }: { items: Stat[] }) {
  const { l } = useLabels();
  const { width } = useWindowDimensions();
  const narrow = width / useFontScale() < 310;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", paddingHorizontal: SPACE[4], gap: SPACE[3] }}>
      {items.map((s) => (
        <View key={s.label} style={{ flexBasis: narrow ? "100%" : "45%", flexGrow: 1, gap: SPACE[1] }}>
          <Text variant="footnote" tone="muted">
            {l(s.label)}
          </Text>
          <Text variant="title3" tone={s.tone === "warn" ? "danger" : s.tone === "ok" ? "ok" : "ink"}>
            {s.value}
          </Text>
          {s.note ? (
            <Text variant="footnote" tone="muted">
              {s.note}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function People({ data: d }: { data: DashboardData }) {
  const { l, language } = useLabels();
  const [expanded, toggle] = useState("");
  const ordered = sortPeople(d.agents, { by: "load", asc: false }, language);
  if (d.people.isPending) return <SkeletonList />;
  if (d.people.isError) return null;
  if (!ordered.length) return <Notice>{l("deskNoPeople")}</Notice>;
  return (
    <Stack>
      {d.numbers ? <Heading word="members" /> : null}
      <GroupedList>
        {ordered.map((p) => {
          const show = !d.numbers || expanded === p.id;
          const load = l("activeWork") + " · " + (p.load ?? "—");
          return (
            <GroupedRow
              key={p.id}
              label={p.name}
              labelLines={0}
              sub={
                join(statusName(l, p), load) +
                (show
                  ? "\n" +
                    columns
                      .slice(2)
                      .map(([key, label]) => l(label) + " " + p[key])
                      .join(" · ")
                  : "")
              }
              subLines={0}
              chevron={!show}
              onPress={d.numbers ? () => toggle(show ? "" : p.id) : undefined}
            />
          );
        })}
      </GroupedList>
      <Notice>{l(d.confirmed ? "deskSource" : "deskNoActions")}</Notice>
    </Stack>
  );
}

export function Dashboard({ queue: q }: { queue: Queue }) {
  const { l, language, message, time } = useLabels();
  const d = useDashboard(q, language, l);
  const [more, toggle] = useState(false);
  const synced = d.snapshot?.asOf ?? d.report?.asOf;
  const error = (d.team && d.live.error) || (d.service && (d.query.error || d.people.error));
  return (
    <Stack>
      <GroupedList>
        <GroupedRow
          label={q.account.label}
          labelLines={0}
          sub={synced ? join(l("latest"), time(synced)) : undefined}
          subLines={0}
          action={{ label: l("refresh"), onPress: d.refresh, disabled: d.busy }}
        />
      </GroupedList>
      {error ? (
        <>
          <Notice>{message(error)}</Notice>
          <Button label={l("retry")} variant="text" onPress={d.refresh} />
        </>
      ) : null}
      {d.team ? (
        <>
          <Heading word="deskNow" />
          {d.now ? <Metrics items={d.now} /> : d.live.isPending ? <SkeletonList /> : null}
        </>
      ) : null}
      {d.service ? (
        <>
          <Heading word={d.team ? "teamActivity" : "myActivity"} />
          <Segmented
            items={periods.map((key) => ({ key, label: key + " " + l("deskDayUnit") }))}
            value={d.days}
            onChange={d.setDays}
            wide
          />
          {d.range ? <Notice>{d.range}</Notice> : null}
          {d.query.isPending ? <SkeletonList /> : null}
          {d.numbers && d.report?.totals?.cases ? (
            <>
              <Metrics items={d.numbers.metrics} />
              <GroupedList>
                {d.numbers.goals.map((g) => (
                  <GroupedRow key={g.label} label={l(g.label)} labelLines={0} sub={g.samples} value={g.percent} />
                ))}
              </GroupedList>
              <Notice>{l("deskCoverage")}</Notice>
            </>
          ) : d.numbers ? (
            <Notice>{l("deskNoCases")}</Notice>
          ) : null}
          {d.report ? <People data={d} /> : null}
        </>
      ) : null}
      {d.groups.length ? (
        <GroupedList>
          <GroupedRow
            label={l("deskProvider")}
            labelLines={0}
            value={String(d.groups.length)}
            chevron={!more}
            sub={more ? l("deskAllTime") : undefined}
            subLines={0}
            onPress={() => toggle(!more)}
          />
          {more
            ? d.groups.map((r) => (
                <GroupedRow
                  key={r.team + ":" + r.admin}
                  label={join(r.inbox, r.person)}
                  labelLines={0}
                  sub={join(
                    l("openMany") + " " + r.active + "/" + r.count,
                    l("deskWaiting") + " " + r.waiting,
                    l("deskOverdue") + " " + r.overdue,
                    l("medianReply") + " " + r.first,
                    l("medianClose") + " " + r.close,
                  )}
                  subLines={0}
                />
              ))
            : null}
        </GroupedList>
      ) : null}
    </Stack>
  );
}
