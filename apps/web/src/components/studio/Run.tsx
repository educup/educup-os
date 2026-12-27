import {
  type Bundle,
  type Draft,
  externalOrigin,
  getLaunchUrl,
  key,
  type RecordApp,
  refOf,
  type Session,
  useJob,
  type Values,
} from "@agenteschat/client/lib/studio-data";
import { useApplication, useFrameControls } from "@agenteschat/client/lib/studio-session";
import { Button } from "@agenteschat/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { publicOrigin } from "@/lib/public-origin";
import { useTheme } from "@/lib/theme";
import { Receipts, WorkspacePrompt } from "./Confirmations";
import {
  Alert,
  Bar,
  Busy,
  Card,
  external,
  type Home,
  Mark,
  Nothing,
  type PageProps,
  Pick,
  Sha,
  ShareLink,
  Status,
  useLabels,
} from "./common";
import { Isolated, type Port } from "./Isolated";

type Running = Home & { app: RecordApp; back: () => void; actions: ReactNode };
type View = PageProps | Running;
function Preview(props: PageProps) {
  const { draft, drafts, c, catalog, select, app } = props;
  const { l } = useLabels();
  const job = useJob(c);
  const [nonce, replace] = useState(key);
  const options = drafts.filter((v) => v.state !== "accepted");
  const start = () =>
    void job.run(async () => {
      if (!draft) return;
      if (draft.runtime === "ready") {
        const result = await c.call<{ url: string }>("live-preview", refOf(draft));
        external(result.url);
      } else {
        await c.call("work", { ...refOf(draft), key: nonce, kind: "open" });
        replace(key());
        select("logs");
      }
    });
  if (!options.length)
    return (
      <Nothing title={l("newDraft")} hint={l("newDraftHint")}>
        <Button onClick={() => select("overview")}>{l("overview")}</Button>
      </Nothing>
    );
  return (
    <>
      <div className="wsapp-between">
        <Pick
          label={l("draft")}
          value={draft?.draftId ?? ""}
          items={options.map((x) => ({ label: x.title + " · " + x.head.slice(0, 8), value: x.draftId }))}
          change={(draft) => select("preview", { draft })}
        />
        <Bar>
          {draft && <ShareLink orgId={c.orgId} to={{ app: app.appId, view: "preview", draft: draft.draftId }} />}
          {draft && catalog.providers.isolatedDevelopment && (draft.editable || draft.runtime === "ready") && (
            <Button variant="default" disabled={job.busy} onClick={start}>
              {l("livePreview")} · {l(draft.runtime)}
            </Button>
          )}
          <Button size="sm" onClick={() => select("code")}>
            {l("code")}
          </Button>
        </Bar>
      </div>
      <Alert value={job.error} />
      {draft && draft.state !== "accepted" ? (
        <SessionView view={props} draft={draft} key={draft.draftId + draft.head} />
      ) : (
        <Nothing title={l("choose")} />
      )}
    </>
  );
}
export default function Run(props: View) {
  if ("select" in props) return <Preview {...props} />;
  if (props.search.standalone) return <Continue {...props} origin={props.search.standalone} />;
  return <SessionView view={props} key={props.app.releaseId} />;
}
function Continue({ origin, c, app, go, back }: Running & { origin: string }) {
  const { l } = useLabels();
  const job = useJob(c);
  return (
    <div className="wsapp-scroll">
      <div className="wsapp-small">
        <Card title={app.name} action={<Mark app={app} />}>
          <p>{l("redirect")}</p>
          <code>{origin}</code>
          <Alert value={job.error} />
          <Bar>
            <Button variant="ghost" onClick={back}>
              {l("back")}
            </Button>
            <Button variant="default" onClick={() => go({ app: app.appId }, true)}>
              {l("openApp")}
            </Button>
            <Button
              disabled={job.busy}
              onClick={() =>
                void job.run(async () => {
                  const url = await getLaunchUrl(c, app, origin);
                  window.location.replace(url);
                }, false)
              }
            >
              {l("standalone")}
            </Button>
          </Bar>
        </Card>
      </div>
    </div>
  );
}
function SessionView({ view, draft }: { view: View; draft?: Draft }) {
  const { app, c } = view;
  const { l } = useLabels();
  const { session, bundle, error, expired, refresh, identity } = useApplication(c, app, publicOrigin(), draft);
  if (error || expired)
    return (
      <Nothing title={l(expired ? "expiredSession" : "launchError")}>
        <Alert value={error} />
        <Bar>
          {"back" in view && (
            <Button variant="ghost" onClick={view.back}>
              {l("back")}
            </Button>
          )}
          <Button onClick={refresh}>{l("retry")}</Button>
        </Bar>
      </Nothing>
    );
  if (!bundle) return <Busy />;
  return <Frame key={identity} {...{ view, draft, session, bundle, refresh }} />;
}
function Frame({
  view,
  draft,
  bundle,
  session,
  refresh,
}: {
  view: View;
  draft?: Draft;
  bundle: Bundle;
  session?: Session;
  refresh: () => void;
}) {
  const { c, catalog, app } = view;
  const { l, locale } = useLabels();
  const theme = useTheme().resolved;
  const handle = useRef<Port | null>(null);
  const send = useCallback((message: Values) => handle.current?.send(message), []);
  const { bridge, ask, receipt, review, full, screen, notice, clear } = useFrameControls(c, session, send);
  const [failed, fail] = useState(false);
  const job = useJob(c);
  const service = externalOrigin(catalog.providers.serviceOrigin ?? "");
  useEffect(() => {
    if (!full) return;
    const exitFullScreen = (event: KeyboardEvent) => {
      if (event.key === "Escape") screen(false);
    };
    window.addEventListener("keydown", exitFullScreen);
    return () => window.removeEventListener("keydown", exitFullScreen);
  }, [full, screen]);
  return (
    <section className="wsapp-host" data-full={full}>
      <header className="wsapp-between wsapp-runbar">
        {draft ? (
          <Bar>
            <Status value="draft" />
            <small>{l("previewOnly")}</small>
            <Sha value={draft.head} />
          </Bar>
        ) : "back" in view ? (
          <Bar>
            <Button variant="ghost" onClick={view.back}>
              {l("title")}
            </Button>
            <Mark app={app} />
            <h1>{app.name}</h1>
          </Bar>
        ) : null}
        <Bar>
          {"actions" in view && view.actions}
          {session && service && (
            <Button
              variant="ghost"
              size="sm"
              disabled={job.busy}
              onClick={() =>
                void job.run(
                  async () =>
                    external(await getLaunchUrl(c, app, "https://" + app.appId + "." + new URL(service).hostname)),
                  false,
                )
              }
            >
              {l("standalone")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={refresh}>
            {l("refresh")}
          </Button>
          <Button size="sm" variant="default" onClick={() => screen(!full)}>
            {l(full ? "exitFull" : "full")}
          </Button>
        </Bar>
      </header>
      <Alert value={job.error} />
      {notice && (
        <div className="wsapp-notice" role="status">
          {l("notice")}
          <Button size="sm" variant="ghost" onClick={clear}>
            {l("dismiss")}
          </Button>
        </div>
      )}
      {failed ? (
        <Alert value={l("launchError")} retry={refresh} />
      ) : (
        <Isolated
          title={app.name}
          bundle={bundle}
          receive={bridge.receive}
          handle={handle}
          theme={theme}
          locale={locale}
          failed={() => fail(true)}
        />
      )}
      {ask ? (
        <WorkspacePrompt ask={ask} app={app} />
      ) : (
        receipt && (
          <Receipts
            app={app}
            c={c}
            id={receipt}
            close={() => {
              review(undefined);
              send({ type: "notice", value: l("refresh") });
            }}
          />
        )
      )}
    </section>
  );
}
