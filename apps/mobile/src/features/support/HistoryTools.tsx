import type { OpenCase, Queue } from "@agenteschat/client/lib/support-desk";
import {
  canExport,
  canReadHandling,
  canReadSide,
  historyFile,
  useArchive,
  useExportZone,
  useHandling,
  useSideThreads,
} from "@agenteschat/client/lib/support-history";
import type { Part } from "@agenteschat/client/lib/support-types";
import { Fragment, useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import { Body, External, Field, join, More, Notice, Pick, Stack, useAction, useLabels } from "./common";

function Parts({ parts }: { parts: Part[] }) {
  const { l, time } = useLabels();
  return (
    <>
      {parts.map((v) => (
        <Body key={v.type + v.id}>
          {join(v.author, time(v.at), v.type === "note" && l("note"), v.redacted ? l("redacted") : v.body || v.type)}
        </Body>
      ))}
    </>
  );
}
export function Older({ queue, now }: { queue: Queue; now: number }) {
  const { l, time, message, label } = useLabels();
  const h = useArchive(queue, l, now);
  const selector = (opt: (typeof h.choices)[number]) => (
    <Pick
      key={opt.title}
      title={opt.title}
      values={opt.items.map((c) => c.value)}
      value={opt.value}
      change={opt.change}
      display={(key) => opt.items.find((c) => key === c.value)?.label ?? l("all")}
    />
  );
  return (
    <Stack>
      {h.item ? (
        <>
          <Button wrap variant="text" label={l("back")} onPress={() => h.select(undefined)} />
          <Body>{h.item.title}</Body>
          <Notice>{join(label(h.item.state), time(h.item.updated))}</Notice>
          <External url={h.item.url} />
          <Parts parts={h.parts} />
        </>
      ) : (
        <>
          <Body>
            {join(
              l("recentDays"),
              queue.account.historyDays,
              l(h.kind === "ticket" ? "archiveTickets" : "archiveGuide"),
            )}
          </Body>
          {h.source ? selector(h.source) : null}
          <Field
            title={l(h.kind === "ticket" ? "archiveTicketTerms" : "archiveTerms")}
            value={h.text}
            change={h.edit}
            limit={180}
          />
          <GroupedList>
            <GroupedRow
              label={h.filterLabel}
              labelLines={0}
              expanded={h.expanded}
              onPress={() => h.toggle(!h.expanded)}
            />
          </GroupedList>
          {h.expanded ? (
            <Stack>
              {selector(h.dates)}
              {(["from", "until"] as const).map((day) => (
                <Field
                  key={day}
                  title={join(l(day), "YYYY-MM-DD")}
                  value={h.values[day]}
                  change={(v) => h.change(day, v)}
                  limit={10}
                />
              ))}
              {h.choices.map(selector)}
              {h.mail ? (
                <Field
                  title={l("archiveEmail")}
                  value={h.values.email}
                  change={(v) => h.change("email", v)}
                  limit={320}
                />
              ) : null}
              <Button variant="text" wrap label={l("archiveReset")} onPress={h.reset} />
            </Stack>
          ) : null}
          {h.problem ? <Notice>{l(h.problem)}</Notice> : null}
          <Button
            variant="primary"
            wrap
            wide
            label={l("searchArchive")}
            loading={h.loading && !h.rows.length}
            disabled={!h.valid || h.loading}
            onPress={h.run}
          />
          {h.changed ? <Body>{l("archiveRefresh")}</Body> : null}
          {h.rows.length ? (
            <GroupedList>
              {h.rows.map((v) => (
                <GroupedRow
                  key={v.externalId}
                  label={v.title || v.externalId}
                  labelLines={2}
                  sub={join(label(v.state), v.channel === "chat" ? l("messenger") : v.channel, time(v.updated))}
                  subLines={0}
                  chevron
                  onPress={() => h.select(v)}
                />
              ))}
            </GroupedList>
          ) : null}
          {!h.rows.length && h.term && !h.error && !h.loading ? (
            <Body>{l(h.more ? "archiveMore" : "noResults")}</Body>
          ) : null}
        </>
      )}
      {h.loading ? <Body>{l("loading")}</Body> : null}
      {h.error ? <Notice>{message(h.error)}</Notice> : null}
      {h.more ? <More loading={h.loading} load={h.more} /> : null}
    </Stack>
  );
}
function Intervals({ item }: { item: OpenCase }) {
  const { l, language, time } = useLabels();
  const h = useHandling(item, l, language, time);
  return (
    <Stack>
      <Notice>{h.note}</Notice>
      {h.total ? <Body>{join(l("intervalClosed"), h.total)}</Body> : null}
      {h.rows.length ? (
        <GroupedList>
          {h.rows.map((v) => (
            <GroupedRow key={v.id} label={join(v.team, v.value)} labelLines={0} sub={v.time} subLines={0} />
          ))}
        </GroupedList>
      ) : null}
      {h.retry ? <Button variant="text" label={l("retry")} onPress={h.retry} /> : null}
      {h.more ? <More loading={false} load={h.more} /> : null}
    </Stack>
  );
}
export function HistoryTools({ item }: { item: OpenCase }) {
  const { l, language, message } = useLabels();
  const [show, set] = useState<"side" | "export" | "handling">();
  const q = useSideThreads(item, show === "side");
  const { run, error, busy } = useAction();
  const { zone, zones, select } = useExportZone(item);
  const [partial, warn] = useState(false);
  const save = async (format: "text" | "pdf") => {
    const doc = await historyFile(item, format, language, zone);
    warn(doc.partial);
    const { shareMade } = await import("../files/source");
    await shareMade(doc.name, doc.bytes, doc.type);
  };
  return (
    <>
      {canReadSide(item) ? (
        <Button
          size="sm"
          variant="text"
          label={l("sideThreads")}
          expanded={show === "side"}
          onPress={() => set(show === "side" ? undefined : "side")}
        />
      ) : null}
      {canReadHandling(item) ? (
        <Button
          size="sm"
          wrap
          variant="text"
          label={l("activeIntervals")}
          expanded={show === "handling"}
          onPress={() => set(show === "handling" ? undefined : "handling")}
        />
      ) : null}
      {show === "handling" && canReadHandling(item) ? <Intervals item={item} key={item.query.externalId} /> : null}
      {canExport(item) ? (
        <Button
          size="sm"
          variant="text"
          label={l("downloadCases")}
          expanded={show === "export"}
          onPress={() => set(show === "export" ? undefined : "export")}
        />
      ) : null}
      {show === "side" ? (
        <>
          <Notice>
            {q.error
              ? message(q.error)
              : q.unavailable
                ? l("notAvailable")
                : !q.threads.length && !q.loading
                  ? l("noSideThreads")
                  : ""}
          </Notice>
          {q.loading ? <Body>{l("loading")}</Body> : null}
          {q.threads.map((t) => (
            <Fragment key={t.id}>
              <Body>{join(l("sideThreads"), t.id)}</Body>
              <Parts parts={t.parts} />
              {t.partial ? <Body>{l("partialExport")}</Body> : null}
            </Fragment>
          ))}
          {q.more ? <More loading={q.loading} load={q.more} /> : null}
        </>
      ) : null}
      {show === "export" ? (
        <>
          <Body>{l("exportInfo")}</Body>
          <Pick title={l("timeZone")} value={zone} values={zones} display={(v) => v} change={select} disabled={busy} />
          <Button
            variant="secondary"
            label={l("savePdf")}
            disabled={busy}
            onPress={() => void run(() => save("pdf"))}
          />
          <Button
            variant="secondary"
            label={l("saveText")}
            disabled={busy}
            onPress={() => void run(() => save("text"))}
          />
          <Notice>{busy ? l("loading") : partial ? l("partialExport") : error}</Notice>
        </>
      ) : null}
    </>
  );
}
