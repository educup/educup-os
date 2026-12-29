import type { OpenCase, Queue } from "@agenteschat/client/lib/support-desk";
import {
  canExport,
  canReadSide,
  historyFile,
  useArchive,
  useExportZone,
  useSideThreads,
} from "@agenteschat/client/lib/support-history";
import type { Part } from "@agenteschat/client/lib/support-types";
import { Button } from "@agenteschat/ui";
import { useState } from "react";
import { saveBlob } from "@/components/artifacts/fileSaver";
import { Alert, Bar, Choice, External, Line, Modal, useAction, useLabels } from "./common";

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
export function Older({ queue, close }: { queue: Queue; close: () => void }) {
  const { l, time, message } = useLabels();
  const h = useArchive(queue);
  return (
    <Modal title={l("olderHistory")} close={close}>
      <small>
        {l("recentDays")} · {queue.account.historyDays} · {l("archiveScope")}
      </small>
      {h.item ? (
        <>
          <Bar>
            <Button onClick={() => h.select(undefined)}>{l("back")}</Button>
            <External url={h.item.url}>{l("openExternal")}</External>
          </Bar>
          <strong>{h.item.title}</strong>
          <Parts parts={h.parts} />
        </>
      ) : (
        <>
          <Line label={l("searchArchive")} type="search" value={h.text} change={h.edit} limit={180} />
          <Button loading={h.loading} disabled={h.text.trim().length < 2} onClick={h.run}>
            {l("searchArchive")}
          </Button>
          {h.rows.map((v) => (
            <Button key={v.externalId} variant="ghost" onClick={() => h.select(v)}>
              {v.title} · {time(v.updated)}
            </Button>
          ))}
          {!h.rows.length && h.term && !h.error && !h.loading && <small>{l("noResults")}</small>}
        </>
      )}
      {h.loading && <small>{l("loading")}</small>}
      {!!h.error && <Alert value={message(h.error)} />}
      {h.more && (
        <Button loading={h.loading} onClick={h.more}>
          {l("more")}
        </Button>
      )}
    </Modal>
  );
}
export function HistoryTools({ item }: { item: OpenCase }) {
  const { l, locale, message } = useLabels();
  const [open, set] = useState<"side" | "export">();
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
          {q.more && (
            <Button onClick={q.more} loading={q.loading}>
              {l("more")}
            </Button>
          )}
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
