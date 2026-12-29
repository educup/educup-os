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
import { Fragment, useState } from "react";
import { Button } from "@/ui";
import { Body, External, Field, join, Notice, Pick, Stack, useAction, useLabels } from "./common";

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
export function Older({ queue }: { queue: Queue }) {
  const { l, time, message } = useLabels();
  const h = useArchive(queue);
  return (
    <Stack>
      <Body>{join(l("recentDays"), queue.account.historyDays, l("archiveScope"))}</Body>
      {h.item ? (
        <>
          <Button variant="text" label={l("back")} onPress={() => h.select(undefined)} />
          <Body>{h.item.title}</Body>
          <External url={h.item.url} />
          <Parts parts={h.parts} />
        </>
      ) : (
        <>
          <Field title={l("searchArchive")} value={h.text} change={h.edit} limit={180} />
          <Button
            variant="secondary"
            label={l("searchArchive")}
            loading={h.loading}
            disabled={h.text.trim().length < 2}
            onPress={h.run}
          />
          {h.rows.map((v) => (
            <Button
              key={v.externalId}
              variant="text"
              label={join(v.title, time(v.updated))}
              onPress={() => h.select(v)}
            />
          ))}
          {!h.rows.length && h.term && !h.error && !h.loading ? <Body>{l("noResults")}</Body> : null}
        </>
      )}
      {h.loading ? <Body>{l("loading")}</Body> : null}
      {h.error ? <Notice>{message(h.error)}</Notice> : null}
      {h.more ? <Button variant="secondary" label={l("more")} loading={h.loading} onPress={h.more} /> : null}
    </Stack>
  );
}
export function HistoryTools({ item }: { item: OpenCase }) {
  const { l, language, message } = useLabels();
  const [show, set] = useState<"side" | "export">();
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
          {q.more ? <Button variant="secondary" label={l("more")} onPress={q.more} loading={q.loading} /> : null}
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
