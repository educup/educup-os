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
import type { Availability, Schedule, Service, Target } from "@agenteschat/client/lib/support-types";
import { Button, Icon, Select } from "@agenteschat/ui";
import { useState } from "react";
import { LoadingList } from "@/components/Loading";
import { Alert, Bar, Check, Choice, Line, Modal, Stack, useAction, useLabels, Values } from "./common";

function Hours({ value: s, change }: { value: Schedule; change: (s: Schedule) => void }) {
  const { l, locale } = useLabels();
  const e = useSchedule(s, change);
  return (
    <Stack>
      <Line label={l("timeZone")} value={s.zone} change={(zone) => change({ ...s, zone })} limit={80} />
      <Bar>
        {daysOfWeek(locale).map(({ day, name }) => (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={s.days.includes(day)}
            key={day}
            onClick={() => change(flip(s, day))}
          >
            {name}
          </Button>
        ))}
      </Bar>
      <div className="sd-time-pair">
        <Line label={l("opensAt")} value={e.start} change={e.setStart} limit={5} />
        <Line label={l("endsAt")} value={e.end} change={e.setEnd} limit={5} />
      </div>
      {!validSchedule(s) && <Alert value={l("calendarError")} />}
    </Stack>
  );
}
export function ServiceSettings({ value: c, set }: { value?: Service; set: (c?: Service) => void }) {
  const { l } = useLabels();
  return (
    <Stack>
      <Check title={l("localService")} checked={!!c} change={(on) => set(on ? defaults : undefined)} />
      {c && (
        <>
          <Check title={l("autoRoute")} checked={c.automatic} change={(automatic) => set({ ...c, automatic })} />
          <div className="sd-time-pair">
            {targets.map((k) => (
              <Line
                key={k}
                label={l(limits[k])}
                value={String(c[k] || "")}
                type="number"
                change={(v) => set({ ...c, [k]: Number(v) })}
              />
            ))}
          </div>
          <Check
            title={l("serviceHours")}
            checked={!!c.hours}
            change={(on) => set({ ...c, hours: on ? office() : undefined })}
          />
          {c.hours && <Hours value={c.hours} change={(hours) => set({ ...c, hours })} />}
          <small>{l("serviceHint")}</small>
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
    <Modal
      small
      title={l("myAvailability")}
      close={close}
      actions={
        <Button
          variant="primary"
          disabled={!m.valid || busy}
          onClick={() =>
            void run(async () => {
              await save(m.profile);
              close();
            })
          }
        >
          {l("save")}
        </Button>
      }
    >
      <Choice
        label={l("myAvailability")}
        value={m.mode}
        items={shiftModes.map((value) => ({ value, label: l(modes[value]) }))}
        change={(v) => m.setMode(v as Availability["mode"])}
      />
      <Check title={l("myShift")} checked={!!m.shift} change={(on) => m.setShift(on ? office() : undefined)} />
      {m.shift && <Hours value={m.shift} change={m.setShift} />}
      <Check title={l("leave")} checked={m.absence} change={m.request} />
      {m.absence && (
        <>
          <small>{office().zone}</small>
          <Line label={l("leaveFrom")} value={m.from} change={m.begin} type="datetime-local" />
          <Line label={l("leaveUntil")} value={m.until} change={m.end} type="datetime-local" />
          {!m.valid && validSchedule(m.shift) && <Alert value={l("leaveError")} />}
        </>
      )}
      <Alert value={error} />
    </Modal>
  );
}
export function AvailabilityLink({ q }: { q: Queue }) {
  const { l, message } = useLabels();
  const { people, roster, me, update } = useRoster(q);
  const [edit, show] = useState(false);
  return (
    <>
      <Button
        className="sd-nav-link"
        variant="bare"
        aria-label={me ? [l("myAvailability"), statusName(l, me), me.load].join(" · ") : l("myAvailability")}
        title={l("myAvailability")}
        disabled={people.isPending}
        onClick={() => {
          if (!roster) void people.refetch();
          show(true);
        }}
      >
        <Icon name="person" size={16} />
        <span>{me ? statusName(l, me) : l("myAvailability")}</span>
        {me?.load != null && (
          <span className="sd-total">
            {me.load} / {q.account.service?.capacity}
          </span>
        )}
      </Button>
      {edit && people.isError && <Alert value={message(people.error)} />}
      {edit && roster && <Profile initial={roster.profile} save={update} close={() => show(false)} />}
    </>
  );
}
export function Teammates({ q, pick }: { q: Queue; pick: (id: string) => void }) {
  const { roster } = useRoster(q);
  const { l } = useLabels();
  return (
    <>
      {roster?.people.map((p) => (
        <Button
          key={p.id}
          variant="bare"
          className="sd-nav-link"
          title={ownerName(l, p)}
          aria-pressed={q.filters.owner === p.id}
          onClick={() => pick(p.id)}
        >
          <Icon name="person" size={16} />
          <span>{p.name}</span>
          {p.load != null && <span className="sd-total">{p.load}</span>}
        </Button>
      ))}
    </>
  );
}
export function Ownership({ item, open }: { item: OpenCase; open: (target: Target) => void }) {
  const { l, time, message } = useLabels();
  const { busy, error, run } = useAction();
  const a = useAssignment(item);
  const d = item.details;
  if (!d) return null;
  const list = a.eligible.map((p) => ({ value: p.id, label: ownerName(l, p) }));
  if (a.transfer) list.unshift({ value: "~none", label: l("unassigned") });
  const first = d.phase === "first";
  return (
    <div className="sd-assignment">
      <div className="sd-assignment-line">
        <span title={l("localOnly")}>{l("localOwner")}</span>
        <Select
          size="sm"
          aria-label={l("localOwner")}
          options={list}
          disabled={!item.permitted("triage") || busy || d.state === "closed" || !list.length}
          value={a.next || "~none"}
          placeholder={l("unassigned")}
          onValueChange={(v) => a.select(v === "~none" ? "" : v)}
        />
      </div>
      {a.people.isError && <Alert value={message(a.people.error)} />}
      {a.canSave && (
        <Bar>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void run(async () => open(await a.change()))}
          >
            {l("assign")}
          </Button>
          <small>{l("localOnly")}</small>
        </Bar>
      )}
      <Alert value={error} />
      {d.slaDueAt && (
        <Values
          values={{ [first ? "firstDue" : "nextDue"]: time(d.slaDueAt), resolutionDue: time(d.resolutionDueAt) }}
        />
      )}
    </div>
  );
}
export function Activity({ q }: { q: Queue }) {
  const { days, set, query, report, agents } = useReports(q);
  const { l, message, time } = useLabels();
  return (
    <Stack>
      <Choice
        label={l("calendarDays")}
        value={days}
        change={set}
        items={periods.map((value) => ({ value, label: value }))}
      />
      {query.isError && <Alert value={message(query.error)} />}
      {query.isPending && <LoadingList />}
      {report && (
        <>
          <small>
            {l("since")} · {time(report.since)}
          </small>
          {report.totals && (
            <>
              <strong>{l("teamActivity")}</strong>
              <Values values={totals(report.totals)} />
              <small>{l("activityScope")}</small>
            </>
          )}
          <strong>{l(report.totals ? "members" : "myActivity")}</strong>
          <small>{l("confirmedWork")}</small>
          {agents.map((p) => (
            <div key={p.id} className="sd-card">
              <strong>{ownerName(l, p)}</strong>
              <Values values={activity(p)} />
            </div>
          ))}
        </>
      )}
    </Stack>
  );
}
