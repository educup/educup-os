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
import { Platform, useWindowDimensions, View } from "react-native";
import { Button, GroupedList, GroupedRow, Segmented, SkeletonList, Text, useFontScale } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { Heading, join, Notice, Stack, useLabels } from "./common";

function Metrics({ items }: { items: Stat[] }) {
  const { l } = useLabels();
  const { width } = useWindowDimensions();
  const narrow = width / useFontScale() < 310;
  // Recreate the flex items only at the breakpoint. iOS can retain their old
  // percentage widths when Dynamic Type changes with the sheet still open.
  return (
    <View
      key={narrow ? "list" : "grid"}
      style={[
        { gap: SPACE[3] },
        Platform.OS !== "android" && { paddingHorizontal: SPACE[4] },
        !narrow && { flexDirection: "row", flexWrap: "wrap" },
      ]}
    >
      {items.map((s) => (
        <View
          key={s.label}
          accessible
          accessibilityLabel={join(l(s.label), s.value, s.note)}
          style={[!narrow && { flexBasis: "45%", flexGrow: 1 }, { gap: SPACE[1] }]}
        >
          <Text variant="title3" tone={s.tone === "warn" ? "danger" : s.tone === "ok" ? "ok" : "ink"}>
            {s.value}
          </Text>
          <Text variant="footnote" tone="muted">
            {l(s.label)}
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
    <>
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
              expanded={d.numbers ? show : undefined}
              onPress={d.numbers ? () => toggle(show ? "" : p.id) : undefined}
            />
          );
        })}
      </GroupedList>
      <Notice>{l(d.confirmed ? "deskSource" : "deskNoActions")}</Notice>
    </>
  );
}

export function Dashboard({ queue: q }: { queue: Queue }) {
  const { l, language, message, time } = useLabels();
  const d = useDashboard(q, language, l);
  const [more, toggle] = useState(false);
  const synced = d.snapshot?.asOf ?? d.report?.asOf;
  const error = (d.team && d.live.error) || (d.service && (d.query.error || d.people.error));
  return (
    <View>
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
          <Stack>
            {d.range ? <Notice>{d.range}</Notice> : null}
            {d.query.isPending ? <SkeletonList /> : null}
            {d.numbers && d.report?.totals?.cases ? (
              <>
                <Metrics items={d.numbers.metrics} />
                <View>
                  <GroupedList>
                    {d.numbers.goals.map((g) => (
                      <GroupedRow
                        key={g.label}
                        label={l(g.label)}
                        labelLines={0}
                        sub={Platform.OS === "android" ? join(g.percent, g.samples) : g.samples}
                        subLines={0}
                        value={Platform.OS === "android" ? undefined : g.percent}
                      />
                    ))}
                  </GroupedList>
                  <Notice>{l("deskCoverage")}</Notice>
                </View>
              </>
            ) : d.numbers ? (
              <Notice>{l("deskNoCases")}</Notice>
            ) : null}
          </Stack>
          {d.report ? <People data={d} /> : null}
        </>
      ) : null}
      {d.groups.length ? (
        <View style={{ paddingTop: SPACE[3] }}>
          <GroupedList>
            <GroupedRow
              label={l("deskProvider")}
              labelLines={0}
              value={String(d.groups.length)}
              expanded={more}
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
        </View>
      ) : null}
    </View>
  );
}
