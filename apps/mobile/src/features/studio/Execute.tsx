import {
  type Bundle,
  type Catalog,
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
import { phoneShell } from "@agenteschat/client/lib/studio-frame";
import { useApplication, useFrameControls } from "@agenteschat/client/lib/studio-session";
import { useCallback, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { WebView } from "react-native-webview";
import { Button, useTheme } from "@/ui";
import { openOwnPage } from "../links/own-page";
import { Approve, Permission } from "./Approve";
import { type Base, Body, Heading, Hint, join, Notice, navigate, Stack, short, useLabels } from "./common";

type Props = Base & { app: RecordApp; draft?: Draft; catalog: Catalog };
export function Execute(p: Props) {
  const { app, c, draft, address, catalog } = p;
  const { l } = useLabels();
  const job = useJob(c);
  const [request, renew] = useState(key);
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
  const live = () =>
    void job.run(async () => {
      if (!draft) return;
      if (draft.runtime === "ready") {
        const r = await c.call<{ url: string }>("live-preview", refOf(draft));
        if (externalOrigin(new URL(r.url).origin)) openOwnPage(r.url);
      } else {
        await c.call("work", { kind: "open", key: request, ...refOf(draft) });
        renew(key());
        navigate({ ...address, view: "logs" });
      }
    });
  const service = externalOrigin(catalog.providers.serviceOrigin ?? "");
  return (
    <Stack>
      <Heading>{app.name}</Heading>
      {draft && <Hint>{join(l("previewOnly"), short(draft.head))}</Hint>}
      <Runtime key={draft ? draft.draftId + draft.head : app.releaseId} {...p} />
      {draft && catalog.providers.isolatedDevelopment && (draft.runtime === "ready" || draft.editable) && (
        <Button
          variant="secondary"
          disabled={job.busy}
          label={join(l("livePreview"), l(draft.runtime))}
          onPress={live}
        />
      )}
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
