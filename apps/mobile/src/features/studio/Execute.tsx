import {
  type Bundle,
  type Catalog,
  type Draft,
  externalOrigin,
  getLaunchUrl,
  type RecordApp,
  type Session,
  useJob,
  useLivePreview,
  type Values,
} from "@agenteschat/client/lib/studio-data";
import { useApplication, useFrameControls } from "@agenteschat/client/lib/studio-session";
import { useCallback, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { WebView } from "react-native-webview";
import { Button, useTheme } from "@/ui";
import { openOwnPage } from "../links/own-page";
import { Approve, Permission } from "./Approve";
import { type Base, Body, Heading, Hint, join, Notice, navigate, Stack, short, useLabels } from "./common";
import { phoneShell } from "./phone-shell";

type Props = Base & { app: RecordApp; draft?: Draft; catalog: Catalog };
export function Execute(p: Props) {
  const { app, c, draft, address, catalog } = p;
  const { l, money } = useLabels();
  const job = useJob(c);
  const live = useLivePreview(c, draft, catalog.providers.isolatedDevelopment, (url) => {
    if (!externalOrigin(new URL(url).origin)) throw Error("url");
    openOwnPage(url);
  });
  const rate = catalog.providers.rates.sandbox;
  const standalone = externalOrigin(address.standalone);
  if (standalone && !draft)
    return (
      <Stack>
        <Heading>{app.name}</Heading>
        <Hint>{l("redirect")}</Hint>
        <Body>{standalone}</Body>
        <Button
          variant="primary"
          label={l("standalone")}
          disabled={job.busy}
          onPress={() => void job.run(async () => openOwnPage(await getLaunchUrl(c, app, standalone)), false)}
        />
        <Button variant="secondary" label={l("openApp")} onPress={() => navigate({ app: app.appId }, true)} />
        <Notice reason={job.error} />
      </Stack>
    );
  const service = externalOrigin(catalog.providers.serviceOrigin ?? "");
  return (
    <Stack>
      <Heading>{app.name}</Heading>
      {draft && <Hint>{join(l("previewOnly"), short(draft.head))}</Hint>}
      <Runtime key={draft ? draft.draftId + draft.head : app.releaseId} {...p} />
      {live.visible && !live.reviewing && (
        <Button
          variant="secondary"
          disabled={live.disabled}
          label={join(
            l(live.label === "stopped" ? "startPreview" : live.label === "ready" ? "openPreview" : live.label),
            live.label === "stopped" && rate > 0 ? money(rate) : undefined,
          )}
          onPress={live.start}
        />
      )}
      {live.visible && (live.failed || live.blocked) && (
        <>
          <Hint>{join(l(live.failed ? "failed" : live.label), live.code)}</Hint>
          <Button variant="text" label={l("logs")} onPress={() => navigate({ ...address, view: "logs" })} />
        </>
      )}
      {live.reviewing && (
        <>
          <Body>{join(l("previewReview"), draft?.title, money(live.reviewing.estimatedCents))}</Body>
          <Hint>{l("externalCosts")}</Hint>
          <Button
            variant="primary"
            disabled={live.busy}
            label={join(l("approve"), money(live.reviewing.estimatedCents))}
            onPress={() => live.decide(true)}
          />
          <Button variant="secondary" disabled={live.busy} label={l("reject")} onPress={() => live.decide(false)} />
          <Button variant="text" disabled={live.busy} label={l("cancel")} onPress={live.dismiss} />
        </>
      )}
      <Notice reason={live.error} />
      {!draft && service && (
        <Button
          variant="secondary"
          label={l("standalone")}
          disabled={job.busy}
          onPress={() =>
            void job.run(
              async () =>
                openOwnPage(await getLaunchUrl(c, app, "https://" + app.appId + "." + new URL(service).hostname)),
              false,
            )
          }
        />
      )}
      <Notice reason={job.error} />
    </Stack>
  );
}
function Runtime(p: Props) {
  const { l } = useLabels();
  const result = useApplication(p.c, p.app, p.origin, p.draft);
  if (result.error || result.expired)
    return (
      <Stack>
        <Hint>{l(result.expired ? "expiredSession" : "launchError")}</Hint>
        <Notice reason={result.error} />
        <Button variant="secondary" label={l("retry")} onPress={result.refresh} />
      </Stack>
    );
  if (!result.bundle) return <Hint>{l("loading")}</Hint>;
  return (
    <Frame {...p} key={result.identity} bundle={result.bundle} session={result.session} refresh={result.refresh} />
  );
}
// The outer page is generated locally. Only its opaque, scripts-only child renders the artifact.
// An explicit wildcard prevents the library from redirecting rejected requests to system apps.
const base = "https://app.invalid/";
function Frame({
  c,
  app,
  bundle,
  session,
  refresh,
}: Props & { bundle: Bundle; session?: Session; refresh: () => void }) {
  const { l, language } = useLabels();
  const { scheme } = useTheme();
  const { height } = useWindowDimensions();
  const view = useRef<WebView<object>>(null);
  const [failed, fail] = useState(false);
  const source = useMemo(() => {
    try {
      return { html: phoneShell(bundle, scheme, language), baseUrl: base };
    } catch {
      return null;
    }
  }, [bundle, scheme, language]);
  const send = useCallback((msg: Values) => view.current?.postMessage(JSON.stringify(msg)), []);
  const { bridge, ask, receipt, review, notice, clear, full, screen } = useFrameControls(c, session, send);
  return (
    <Stack>
      {!source || failed ? (
        <Hint>{l("launchError")}</Hint>
      ) : (
        <View style={{ height: Math.max(320, height * (full ? 0.91 : 0.64)) }}>
          <WebView<object>
            key={scheme + language}
            ref={view}
            source={source}
            originWhitelist={["*"]}
            javaScriptEnabled
            incognito
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            cacheEnabled={false}
            domStorageEnabled={false}
            allowFileAccess={false}
            allowUniversalAccessFromFileURLs={false}
            allowFileAccessFromFileURLs={false}
            allowsLinkPreview={false}
            mixedContentMode="never"
            setSupportMultipleWindows={true}
            javaScriptCanOpenWindowsAutomatically={false}
            onShouldStartLoadWithRequest={(req) =>
              req.url === base || req.url === "about:srcdoc" || req.url === "about:blank"
            }
            onOpenWindow={() => {}}
            onError={() => fail(true)}
            onContentProcessDidTerminate={() => fail(true)}
            onRenderProcessGone={() => fail(true)}
            onMessage={(event) => {
              const { data } = event.nativeEvent;
              if (typeof data !== "string" || data.length > 361000) return;
              try {
                void bridge.receive(JSON.parse(data));
              } catch {}
            }}
          />
        </View>
      )}
      {notice && <Button variant="text" label={l("notice")} onPress={clear} />}
      <Button variant="text" label={l("refresh")} onPress={refresh} />
      <Button variant="text" label={l(full ? "exitFull" : "full")} onPress={() => screen(!full)} />
      {ask ? (
        <Permission ask={ask} app={app} />
      ) : (
        receipt && (
          <Approve
            c={c}
            app={app}
            id={receipt}
            close={() => {
              review(undefined);
              send({ type: "notice", value: l("refresh") });
            }}
          />
        )
      )}
    </Stack>
  );
}
