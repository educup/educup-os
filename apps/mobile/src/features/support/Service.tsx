import type { OpenCase, Queue } from "@agenteschat/client/lib/support-desk";
import {
  activity,
  daysOfWeek,
  defaults,
  flip,
  limits,
  modes,
  office,
  ownerName,
  periods,
  shiftModes,
  statusName,
  targets,
  totals,
  useAssignment,
  useAvailability,
  useReports,
  useRoster,
  useSchedule,
  validSchedule,
} from "@agenteschat/client/lib/support-service";
import type { Availability, Schedule, Service } from "@agenteschat/client/lib/support-types";
import { useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import { Body, Check, Facts, Field, Heading, join, Named, Notice, Pick, Stack, useAction, useLabels } from "./common";

function Hours({ value: s, change }: { value: Schedule; change: (s: Schedule) => void }) {
  const { l, language } = useLabels();
  const e = useSchedule(s, change);
  return (
    <Stack>
      <Field title={l("timeZone")} value={s.zone} change={(zone) => change({ ...s, zone })} limit={80} />
      <GroupedList>
        {daysOfWeek(language).map(({ day, name }) => (
          <GroupedRow key={day} label={name} toggle={s.days.includes(day)} onPress={() => change(flip(s, day))} />
        ))}
      </GroupedList>
      <Field title={l("opensAt")} value={e.start} change={e.setStart} limit={5} />
      <Field title={l("endsAt")} value={e.end} change={e.setEnd} limit={5} />
      {!validSchedule(s) && <Notice>{l("calendarError")}</Notice>}
    </Stack>
  );
}
export function ServiceSettings({ value: c, set }: { value?: Service; set: (c?: Service) => void }) {
  const { l } = useLabels();
  return (
    <Stack>
      <Check title={l("localService")} value={!!c} change={(on) => set(on ? defaults : undefined)} />
      {c && (
        <>
          <Check title={l("autoRoute")} value={c.automatic} change={(automatic) => set({ ...c, automatic })} />
          {targets.map((k) => (
            <Field
              key={k}
              title={l(limits[k])}
              value={String(c[k] || "")}
              change={(v) => set({ ...c, [k]: Number(v) })}
            />
          ))}
          <Check
            title={l("serviceHours")}
            value={!!c.hours}
            change={(on) => set({ ...c, hours: on ? office() : undefined })}
          />
          {c.hours && <Hours value={c.hours} change={(hours) => set({ ...c, hours })} />}
          <Notice>{l("serviceHint")}</Notice>
        </>
      )}
    </Stack>
  );
}
function Profile({
  initial,
  save,
  close,
}: {
  initial: Availability;
  save: (v: Availability) => Promise<void>;
  close: () => void;
}) {
  const { l } = useLabels();
  const m = useAvailability(initial);
  const { run, busy, error } = useAction();
  return (
    <Stack>
      <Pick
        title={l("myAvailability")}
        value={m.mode}
        values={shiftModes}
        display={(v) => l(modes[v])}
        change={m.setMode}
      />
      <Check title={l("myShift")} value={!!m.shift} change={(on) => m.setShift(on ? office() : undefined)} />
      {m.shift && <Hours value={m.shift} change={m.setShift} />}
      <Check title={l("leave")} value={m.absence} change={m.request} />
      {m.absence && (
        <>
          <Notice>{join(office().zone, "YYYY-MM-DD HH:MM")}</Notice>
          <Field title={l("leaveFrom")} value={m.from.replace("T", " ")} change={m.begin} limit={16} />
          <Field title={l("leaveUntil")} value={m.until.replace("T", " ")} change={m.end} limit={16} />
          {!m.valid && validSchedule(m.shift) && <Notice>{l("leaveError")}</Notice>}
        </>
      )}
      <Button
        variant="primary"
        label={l("save")}
        loading={busy}
        disabled={!m.valid}
        onPress={() =>
          void run(async () => {
            await save(m.profile);
            close();
          })
        }
      />
      <Notice>{error}</Notice>
    </Stack>
  );
}
export function ServiceMenu({ q }: { q: Queue }) {
  const { l, message } = useLabels();
  const { people, roster, me, update } = useRoster(q);
  const [edit, show] = useState(false);
  const [stats, report] = useState(false);
  return (
    <Stack>
      <GroupedList>
        <GroupedRow
          label={l("myAvailability")}
          sub={me && join(statusName(l, me), me.load != null && me.load + " / " + q.account.service?.capacity)}
          chevron
          disabled={people.isPending}
          onPress={() => {
            if (!roster) void people.refetch();
            show(!edit);
          }}
        />
        <GroupedRow label={l("dashboard")} chevron onPress={() => report(!stats)} />
      </GroupedList>
      {people.isError && <Notice>{message(people.error)}</Notice>}
      {edit && roster && <Profile initial={roster.profile} save={update} close={() => show(false)} />}
      {stats && <Activity q={q} />}
    </Stack>
  );
}
export function OwnerFilter({ q }: { q: Queue }) {
  const { l } = useLabels();
  const { roster } = useRoster(q);
  return (
    <Named
      title={l("localOwner")}
      items={roster?.people ?? []}
      value={q.filters.owner ?? ""}
      change={(id) => q.update({ owner: id || undefined, view: "all" })}
      none={l("allOwners")}
    />
  );
}
export function Ownership({ item, open }: { item: OpenCase; open: (id: string) => void }) {
  const { l, time, message } = useLabels();
  const { busy, error, run } = useAction();
  const a = useAssignment(item);
  const d = item.details;
  if (!d) return null;
  return (
    <Stack>
      {item.permitted("triage") && d.state !== "closed" ? (
        <Named
          title={l("localOwner")}
          items={a.eligible.map((p) => ({ id: p.id, name: ownerName(l, p) }))}
          none={a.transfer ? l("unassigned") : undefined}
          value={a.next}
          change={a.select}
        />
      ) : (
        <Facts values={{ localOwner: a.owner?.name ?? l("unassigned") }} />
      )}
      {a.people.isError && <Notice>{message(a.people.error)}</Notice>}
      {a.canSave && (
        <>
          <Notice>{l("localOnly")}</Notice>
          <Button
            variant="primary"
            label={l("assign")}
            loading={busy}
            onPress={() => void run(async () => open((await a.change()).externalId))}
          />
        </>
      )}
      <Notice>{error}</Notice>
      {d.slaDueAt && (
        <Facts
          values={{
            [d.phase === "first" ? "firstDue" : "nextDue"]: time(d.slaDueAt),
            resolutionDue: time(d.resolutionDueAt),
          }}
        />
      )}
    </Stack>
  );
}
function Activity({ q }: { q: Queue }) {
  const { days, set, query, report, agents } = useReports(q);
  const { l, message, time } = useLabels();
  return (
    <Stack>
      <Pick title={l("calendarDays")} value={days} change={set} values={periods} />
      {query.isError && <Notice>{message(query.error)}</Notice>}
      {query.isPending && <Body>{l("loading")}</Body>}
      {report && (
        <>
          <Notice>{join(l("since"), time(report.since))}</Notice>
          {report.totals && (
            <>
              <Heading word="teamActivity" />
              <Facts values={totals(report.totals)} />
              <Notice>{l("activityScope")}</Notice>
            </>
          )}
          <Heading word={report.totals ? "members" : "myActivity"} />
          <Notice>{l("confirmedWork")}</Notice>
          {agents.map((p) => (
            <Stack key={p.id}>
              <Body>{ownerName(l, p)}</Body>
              <Facts values={activity(p)} />
            </Stack>
          ))}
        </>
      )}
    </Stack>
  );
}
