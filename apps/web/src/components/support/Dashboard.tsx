import {
  columns,
  type DashboardData,
  periods,
  type ReportSort,
  type Stat,
  sortPeople,
  useDashboard,
  useTeamSnapshot,
} from "@agenteschat/client/lib/support-dashboard";
import type { Queue } from "@agenteschat/client/lib/support-desk";
import { statusName } from "@agenteschat/client/lib/support-service";
import { Button, Dialog, DialogBody, Disclosure, Icon, Meter, Segmented } from "@agenteschat/ui";
import { useState } from "react";
import { LoadingLine } from "@/components/Loading";
import { Alert, Bar, Choice, named, useLabels } from "./common";

function Stats({ items, compact = false }: { items: Stat[]; compact?: boolean }) {
  const { l } = useLabels();
  return (
    <dl className="sd-stats" data-compact={compact}>
      {items.map(({ label, value, note, tone }) => (
        <div key={label}>
          <dt>{l(label)}</dt>
          <dd data-tone={tone}>{value}</dd>
          {note && <dd className="sd-stat-note">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function Waiting({ tall = false }: { tall?: boolean }) {
  const { l } = useLabels();
  return (
    <div role="status" aria-label={l("loading")} className="sd-stats-loading" data-tall={tall}>
      <LoadingLine width="76%" />
      <LoadingLine width="95%" />
      {tall && <LoadingLine width="65%" />}
    </div>
  );
}

function Problem({ error, retry }: { error: unknown; retry: () => void }) {
  const { l, message } = useLabels();
  return (
    <Bar>
      <Alert value={message(error)} />
      <Button size="sm" onClick={retry}>
        {l("retry")}
      </Button>
    </Bar>
  );
}

function Targets({ data }: { data: NonNullable<DashboardData["numbers"]> }) {
  const { l } = useLabels();
  return (
    <section className="sd-goals" aria-label={l("deskSummary")}>
      {data.goals.map(({ label, count, total, percent, samples }) => (
        <div key={label} className="sd-goal">
          <div>
            <span>{l(label)}</span>
            <strong>{percent}</strong>
          </div>
          {total ? <Meter size="sm" label={l(label)} value={count} max={total} /> : <div className="sd-goal-empty" />}
          <small>{samples}</small>
        </div>
      ))}
    </section>
  );
}

function Operators({ data: d }: { data: DashboardData }) {
  const { l, locale } = useLabels();
  const [sort, set] = useState<ReportSort>({ by: "load", asc: false });
  const rows = sortPeople(d.agents, sort, locale);
  const team = !!d.numbers;
  if (d.people.isError) return <Problem error={d.people.error} retry={() => void d.people.refetch()} />;
  if (d.people.isPending) return <Waiting />;
  if (!rows.length) return <small>{l("deskNoPeople")}</small>;
  const heading = l(team ? "members" : "myActivity");
  return (
    <section className="sd-dash-section" aria-label={heading}>
      {team && <h3>{heading}</h3>}
      <div className="sd-dash-table">
        <table aria-label={heading}>
          <thead>
            <tr>
              {columns.map(([key, label]) => (
                <th
                  key={key}
                  scope="col"
                  aria-sort={team && key === sort.by ? (sort.asc ? "ascending" : "descending") : undefined}
                >
                  {team ? (
                    <Button
                      variant="bare"
                      wrap
                      onClick={() => set({ by: key, asc: key === sort.by ? !sort.asc : key === "name" })}
                    >
                      {l(label)}
                      {key === sort.by && <Icon name={sort.asc ? "sortAsc" : "sortDesc"} size={14} />}
                    </Button>
                  ) : (
                    l(label)
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <th scope="row">
                  <div className="sd-dash-name">
                    <b dir="auto">{p.name}</b>
                    <small data-state={p.full ? "full" : p.state}>{statusName(l, p)}</small>
                  </div>
                </th>
                {columns.slice(1).map(([key, label]) => (
                  <td key={key} data-now={key === "load"}>
                    <span className="sd-narrow-label">{l(label)}</span>
                    {p[key] ?? <span title={l("deskUnknown")}>{"—"}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>{l(d.confirmed ? "deskSource" : "deskNoActions")}</small>
    </section>
  );
}

function Distribution({ data: b }: { data: NonNullable<DashboardData["breakdown"]> }) {
  const { l } = useLabels();
  const [open, toggle] = useState(false);
  return (
    <Disclosure className="sd-explore" summary={l("deskAnalysis")} onOpenChange={toggle}>
      {open && (
        <section className="sd-dash-section" aria-label={l("deskAnalysis")}>
          <Choice
            label={l("deskTrendName")}
            value={b.key}
            change={b.setKey}
            items={b.menu.map((v) => ({ value: v.key, label: v.label }))}
          />
          <small>{b.hint}</small>
          {b.total ? (
            <div className="sd-dash-section">
              {b.rows.map((v) => (
                <div className="sd-distribution" key={v.name}>
                  <span>{v.name}</span>
                  <Meter size="sm" label={v.name} value={v.count} max={v.max} />
                  <strong>
                    {v.value} <small>{v.percent}</small>
                  </strong>
                </div>
              ))}
            </div>
          ) : (
            <small>{l("deskTrendEmpty")}</small>
          )}
        </section>
      )}
    </Disclosure>
  );
}
function Monitor({ queue }: { queue: Queue }) {
  const { l, time } = useLabels();
  const { id, choose, options, toggle, open, rows, snapshot, query } = useTeamSnapshot(queue);
  if (!id) return null;
  return (
    <Disclosure className="sd-provider-breakdown" summary={l("deskMonitor")} onOpenChange={toggle}>
      {open && (
        <section className="sd-dash-section" aria-label={l("deskMonitor")}>
          <small>{l("deskMonitorHelp")}</small>
          <div className="sd-dash-head">
            {options.length > 1 ? (
              <Choice label={l("teamInbox")} items={named(options)} value={id} change={choose} />
            ) : (
              <strong>{options[0]?.name}</strong>
            )}
            {snapshot?.available && (
              <Bar>
                <small>{time(snapshot.asOf)}</small>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="refresh"
                  loading={query.isFetching}
                  onClick={() => void query.refetch()}
                >
                  {l("refresh")}
                </Button>
              </Bar>
            )}
          </div>
          {query.isError ? (
            <Problem error={query.error} retry={() => void query.refetch()} />
          ) : !snapshot ? (
            <Waiting />
          ) : !snapshot.available ? (
            <small role="status">{l("deskNoMonitor")}</small>
          ) : !rows.length ? (
            <small>{l("deskMonitorEmpty")}</small>
          ) : (
            <div className="sd-dash-table">
              <table aria-label={l("deskMonitor")}>
                <thead>
                  <tr>
                    {(["assignee", "openMany", "deskIdle", "snoozedMany"] as const).map((k) => (
                      <th key={k} scope="col">
                        {l(k)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.admin}>
                      <th scope="row" dir="auto">
                        {row.name}
                      </th>
                      {(
                        [
                          ["openMany", row.open],
                          ["deskIdle", row.idle],
                          ["snoozedMany", row.snoozed],
                        ] as const
                      ).map(([label, n]) => (
                        <td key={label}>
                          <span className="sd-narrow-label">{l(label)}</span>
                          {n}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </Disclosure>
  );
}

function Breakdown({ data: d }: { data: DashboardData }) {
  const { l } = useLabels();
  const [open, setOpen] = useState(false);
  if (!d.groups.length) return null;
  const labels = [
    "deskOwner",
    "deskTotal",
    "openMany",
    "deskWaiting",
    "deskOverdue",
    "medianReply",
    "medianClose",
  ] as const;
  return (
    <Disclosure
      className="sd-provider-breakdown"
      summary={l("deskProvider") + " · " + d.groups.length}
      onOpenChange={setOpen}
    >
      {open && (
        <div className="sd-dash-section">
          <small>{l("deskAllTime")}</small>
          <div className="sd-dash-table">
            <table aria-label={l("deskProvider")}>
              <thead>
                <tr>
                  {labels.map((key) => (
                    <th key={key} scope="col">
                      {l(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.groups.map((row) => (
                  <tr key={row.team + ":" + row.admin}>
                    <th scope="row">
                      <div className="sd-dash-name">
                        <b dir="auto">{row.inbox}</b>
                        <small dir="auto">{row.person}</small>
                      </div>
                    </th>
                    {[row.count, row.active, row.waiting, row.overdue, row.first, row.close].map((value, i) => {
                      const key = labels[i + 1];
                      return (
                        key && (
                          <td key={key}>
                            <span className="sd-narrow-label">{l(key)}</span>
                            {value}
                          </td>
                        )
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Disclosure>
  );
}

export function Dashboard({ queue, close }: { queue: Queue; close: () => void }) {
  const { l, locale, time } = useLabels();
  const d = useDashboard(queue, locale, l);
  const synced = d.snapshot?.asOf ?? d.report?.asOf;
  return (
    <Dialog
      open
      title={l("dashboard")}
      closeLabel={l("dismiss")}
      size="lg"
      onOpenChange={(v) => {
        if (!v) close();
      }}
      actions={
        <Button
          size="sm"
          iconOnly
          variant="ghost"
          icon="refresh"
          title={l("refresh")}
          aria-label={l("refresh")}
          loading={d.busy}
          onClick={d.refresh}
        />
      }
    >
      <DialogBody>
        <div className="sd-dashboard">
          {d.team && (
            <section className="sd-dash-section" aria-label={l("deskNow")}>
              <div className="sd-dash-head">
                <h3>{l("deskNow")}</h3>
                {synced && (
                  <small>
                    {l("latest")} · {time(synced)}
                  </small>
                )}
              </div>
              {d.live.isError ? (
                <Problem error={d.live.error} retry={() => void d.live.refetch()} />
              ) : d.now ? (
                <Stats items={d.now} compact />
              ) : (
                <Waiting />
              )}
            </section>
          )}
          {d.service && (
            <section className="sd-dash-section" aria-label={l("deskPeriod")}>
              <div className="sd-dash-head">
                <div>
                  <h3>{l(d.team ? "teamActivity" : "myActivity")}</h3>
                  {d.range && <small>{d.range}</small>}
                </div>
                <Segmented
                  size="sm"
                  label={l("deskPeriod")}
                  value={d.days}
                  onValueChange={d.setDays}
                  options={periods.map((value) => ({ value, label: value + " " + l("deskDayUnit") }))}
                />
              </div>
              {d.query.isError ? (
                <Problem error={d.query.error} retry={() => void d.query.refetch()} />
              ) : d.query.isPending ? (
                <Waiting tall />
              ) : (
                d.numbers &&
                (d.report?.totals?.cases ? (
                  <>
                    <Stats items={d.numbers.metrics} />
                    <Targets data={d.numbers} />
                    <small>{l("deskCoverage")}</small>
                    {d.breakdown && <Distribution data={d.breakdown} />}
                  </>
                ) : (
                  <small>{l("deskNoCases")}</small>
                ))
              )}
            </section>
          )}
          {d.report && <Operators data={d} />}
          <Breakdown data={d} />
          {d.team && <Monitor queue={queue} />}
        </div>
      </DialogBody>
    </Dialog>
  );
}
