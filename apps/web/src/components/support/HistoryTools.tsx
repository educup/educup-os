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
import { Button } from "@agenteschat/ui";
import { useState } from "react";
import { saveBlob } from "@/components/artifacts/fileSaver";
import { Alert, Bar, Choice, External, Line, Modal, More, useAction, useLabels } from "./common";

function Parts({ parts }: { parts: Part[] }) {
  const { l, time } = useLabels();
  return (
    <>
      {parts.map((v) => (
        <div key={v.type + v.id} className="sd-copy">
          <small>
            {v.author} · {time(v.at)} {v.type === "note" ? l("note") : ""}
          </small>
          <div>{v.redacted ? l("redacted") : v.body || v.type}</div>
        </div>
      ))}
    </>
  );
}
export function Older({ queue, now, close }: { queue: Queue; now: number; close: () => void }) {
  const { l, time, message, show } = useLabels();
  const h = useArchive(queue, l, now);
  const selector = (opt: (typeof h.choices)[number]) => (
    <Choice key={opt.title} label={opt.title} value={opt.value} change={opt.change} items={opt.items} />
  );
  return (
    <Modal title={l("olderHistory")} close={close}>
      {h.item ? (
        <>
          <Bar>
            <Button onClick={() => h.select(undefined)}>{l("back")}</Button>
            <External url={h.item.url}>{l("openExternal")}</External>
          </Bar>
          <strong>{h.item.title}</strong>
          <small>
            {show(h.item.state)} · {time(h.item.updated)}
          </small>
          <Parts parts={h.parts} />
        </>
      ) : (
        <>
          <form
            className="sd-stack"
            onSubmit={(event) => {
              event.preventDefault();
              h.run();
            }}
          >
            <small>
              {l("recentDays")} · {queue.account.historyDays} ·{" "}
              {l(h.kind === "ticket" ? "archiveTickets" : "archiveGuide")}
            </small>
            {h.source && selector(h.source)}
            <Line
              label={l(h.kind === "ticket" ? "archiveTicketTerms" : "archiveTerms")}
              type="search"
              value={h.text}
              change={h.edit}
              limit={180}
            />
            {h.expanded && (
              <div className="sd-stack">
                {selector(h.dates)}
                <div className="sd-pair">
                  {(["from", "until"] as const).map((day) => (
                    <Line key={day} type="date" label={l(day)} value={h.values[day]} change={(v) => h.change(day, v)} />
                  ))}
                  {h.choices.map(selector)}
                  {h.mail && (
                    <Line
                      label={l("archiveEmail")}
                      value={h.values.email}
                      change={(v) => h.change("email", v)}
                      limit={320}
                    />
                  )}
                </div>
              </div>
            )}
            <Alert value={h.problem ? l(h.problem) : undefined} />
            <Bar>
              <Button type="button" icon="filter" aria-expanded={h.expanded} onClick={() => h.toggle(!h.expanded)}>
                {h.filterLabel}
              </Button>
              {h.expanded && (
                <Button type="button" variant="ghost" onClick={h.reset}>
                  {l("archiveReset")}
                </Button>
              )}
              <Button
                variant="primary"
                type="submit"
                loading={h.loading && !h.rows.length}
                disabled={!h.valid || h.loading}
              >
                {l("searchArchive")}
              </Button>
            </Bar>
          </form>
          {h.changed && <small role="status">{l("archiveRefresh")}</small>}
          {h.rows.length > 0 && (
            <section aria-label={l("archiveResults")} className="sd-tool-group">
              {h.rows.map((v) => (
                <Button key={v.externalId} variant="ghost" className="sd-tool-row" onClick={() => h.select(v)}>
                  <span className="sd-archive-title">
                    <strong>{v.title || v.externalId}</strong>
                    <small>
                      {[show(v.state), v.channel === "chat" ? l("messenger") : v.channel, time(v.updated)]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </span>
                </Button>
              ))}
            </section>
          )}
          {!h.rows.length && h.term && !h.error && !h.loading && (
            <small role="status">{l(h.more ? "archiveMore" : "noResults")}</small>
          )}
        </>
      )}
      {h.loading && <small>{l("loading")}</small>}
      {!!h.error && <Alert value={message(h.error)} />}
      {h.more && <More loading={h.loading} load={h.more} />}
    </Modal>
  );
}
function Intervals({ item }: { item: OpenCase }) {
  const { l, locale, time } = useLabels();
  const h = useHandling(item, l, locale, time);
  return (
    <>
      <small role="status">{h.note}</small>
      {h.total && (
        <div className="sd-time-summary">
          <span>{l("intervalClosed")}</span>
          <strong>{h.total}</strong>
        </div>
      )}
      {h.rows.map((v) => (
        <div key={v.id} className="sd-time-entry">
          <div className="sd-time-summary">
            <strong dir="auto">{v.team}</strong>
            <span>{v.value}</span>
          </div>
          <small>{v.time}</small>
        </div>
      ))}
      {h.retry && <Button onClick={h.retry}>{l("retry")}</Button>}
      {h.more && <More loading={false} load={h.more} />}
    </>
  );
}

export function HistoryTools({ item }: { item: OpenCase }) {
  const { l, locale, message } = useLabels();
  const [open, set] = useState<"side" | "export" | "handling">();
  const q = useSideThreads(item, open === "side");
  const { run, error, busy } = useAction();
  const { zone, zones, select } = useExportZone(item);
  const [partial, warn] = useState(false);
  const download = async (format: "text" | "pdf") => {
    const doc = await historyFile(item, format, locale, zone);
    warn(doc.partial);
    saveBlob(new Blob([doc.bytes], { type: doc.type }), doc.name);
  };
  const url = item.details?.url;
  return (
    <>
      {canReadSide(item) && (
        <Button size="sm" variant="ghost" onClick={() => set("side")}>
          {l("sideThreads")}
        </Button>
      )}
      {canReadHandling(item) && (
        <Button size="sm" variant="ghost" onClick={() => set("handling")}>
          {l("activeIntervals")}
        </Button>
      )}
      {open === "handling" && canReadHandling(item) && (
        <Modal title={l("activeIntervals")} close={() => set(undefined)}>
          <Intervals item={item} key={item.query.externalId} />
        </Modal>
      )}
      {canExport(item) && (
        <Button size="sm" variant="ghost" onClick={() => set("export")}>
          {l("downloadCases")}
        </Button>
      )}
      {open === "side" && (
        <Modal title={l("sideThreads")} close={() => set(undefined)}>
          {url && <External url={url}>{l("openExternal")}</External>}
          {q.error ? (
            <Alert value={message(q.error)} />
          ) : q.unavailable ? (
            <small>{l("notAvailable")}</small>
          ) : !q.threads.length && !q.loading ? (
            <small>{l("noSideThreads")}</small>
          ) : null}
          {q.loading && <small>{l("loading")}</small>}
          {q.threads.map((t) => (
            <section key={t.id}>
              <strong>
                {l("sideThreads")} · {t.id}
              </strong>
              <Parts parts={t.parts} />
              {t.partial && <small>{l("partialExport")}</small>}
            </section>
          ))}
          {q.more && <More loading={q.loading} load={q.more} />}
        </Modal>
      )}
      {open === "export" && (
        <Modal title={l("downloadCases")} close={() => set(undefined)} small>
          <strong>{item.details?.title}</strong>
          <small>{l("exportInfo")}</small>
          <Choice
            label={l("timeZone")}
            value={zone}
            items={zones.map((v) => ({ label: v, value: v }))}
            change={select}
            disabled={busy}
          />
          <Bar>
            <Button disabled={busy} onClick={() => void run(() => download("pdf"))}>
              {l("savePdf")}
            </Button>
            <Button disabled={busy} onClick={() => void run(() => download("text"))}>
              {l("saveText")}
            </Button>
          </Bar>
          {busy && <small>{l("loading")}</small>}
          {partial && <small>{l("partialExport")}</small>}
          <Alert value={error} />
        </Modal>
      )}
    </>
  );
}
