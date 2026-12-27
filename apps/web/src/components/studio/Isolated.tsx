import type { Bundle, Values } from "@agenteschat/client/lib/studio-data";
import { frameHtml, objectValue } from "@agenteschat/client/lib/studio-frame";
import { useLayoutEffect, useMemo, useRef } from "react";

export type Port = { send: (payload: Values) => void };
export function Isolated({
  bundle,
  title,
  locale,
  theme,
  receive,
  handle,
  failed,
}: {
  bundle: Bundle;
  title: string;
  locale: string;
  theme: string;
  receive: (input: unknown) => void;
  handle: { current: Port | null };
  failed: () => void;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const source = useMemo(() => {
    try {
      return frameHtml(bundle);
    } catch {
      return "";
    }
  }, [bundle]);
  const current = useRef({ locale, theme, receive, failed });
  current.current = { locale, theme, receive, failed };
  useLayoutEffect(() => {
    const view = iframe.current;
    if (!view || !source) {
      current.current.failed();
      return;
    }
    let port: MessagePort | undefined;
    let loaded = false;
    const onload = () => {
      if (loaded) {
        port?.close();
        handle.current = null;
        current.current.failed();
      }
      loaded = true;
    };
    const ready = (event: MessageEvent<unknown>) => {
      if (
        port ||
        !view.contentWindow ||
        event.source !== view.contentWindow ||
        event.origin !== "null" ||
        !objectValue(event.data) ||
        event.data.type !== "app-ready" ||
        event.data.version !== 1 ||
        event.ports.length !== 1 ||
        !event.ports[0]
      )
        return;
      port = event.ports[0];
      const open = port;
      open.onmessage = (e) => current.current.receive(e.data);
      handle.current = { send: (payload) => open.postMessage(payload) };
      open.postMessage({ type: "locale", value: current.current.locale });
      open.postMessage({ type: "theme", value: current.current.theme });
    };
    window.addEventListener("message", ready);
    view.addEventListener("load", onload);
    view.srcdoc = source;
    return () => {
      window.removeEventListener("message", ready);
      view.removeEventListener("load", onload);
      port?.close();
      handle.current = null;
    };
  }, [source, handle]);
  useLayoutEffect(() => {
    handle.current?.send({ type: "theme", value: theme });
    handle.current?.send({ type: "locale", value: locale });
  }, [locale, theme, handle]);
  return (
    <iframe
      ref={iframe}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={title}
      className="wsapp-sandbox"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-write 'none'; clipboard-read 'none'"
    />
  );
}
