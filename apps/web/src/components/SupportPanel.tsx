import { isolatedPage } from "@agenteschat/client/lib/isolated-page";
import { attachReadPanel, type PanelRead, PostMessageTransport } from "@agenteschat/client/lib/panel-bridge";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

type Props = {
  // Fresh host-generated ID for every authorized display, including a revisit to the same case.
  sessionId: string;
  read?: PanelRead;
  fallback?: ReactNode;
  title: string;
  html: string;
  display: { theme: "light" | "dark"; locale: string };
  initial: { input: Record<string, unknown>; text: string; data?: Record<string, unknown> };
};

export function SupportPanel(props: Props) {
  return <Session key={props.sessionId} {...props} />;
}

function Session({ title, html, display, initial, read, fallback: approvedData }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const active = useRef<Awaited<ReturnType<typeof attachReadPanel>> | null>(null);
  const [failed, setFailed] = useState(false);
  const [height, setHeight] = useState(320);
  const latest = useRef(display);
  useLayoutEffect(() => {
    latest.current = display;
    active.current?.update(display);
  }, [display]);
  useLayoutEffect(() => {
    if (failed) return;
    const element = frame.current;
    const target = element?.contentWindow;
    if (!element || !target || !URL.createObjectURL) {
      setFailed(true);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const url = URL.createObjectURL(new Blob([isolatedPage(html)], { type: "text/html" }));
    const fallback = () => {
      if (!signal.aborted) {
        controller.abort();
        setFailed(true);
      }
    };
    const timer = setTimeout(fallback, 5000);
    let loaded = false;
    const onLoad = () => {
      if (loaded) fallback();
      loaded = true;
    };
    element.addEventListener("load", onLoad);
    void attachReadPanel(
      new PostMessageTransport(target, target),
      latest.current,
      initial,
      setHeight,
      fallback,
      signal,
      () => clearTimeout(timer),
      read,
    )
      .then((bridge) => {
        if (signal.aborted) {
          bridge.close();
          return;
        }
        active.current = bridge;
        element.src = url;
      })
      .catch(fallback);
    return () => {
      clearTimeout(timer);
      controller.abort();
      active.current = null;
      element.removeEventListener("load", onLoad);
      element.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [html, initial, failed, read]);
  if (failed) return approvedData ?? <p>{initial.text}</p>;
  return (
    <iframe
      ref={frame}
      title={title}
      height={height}
      width="100%"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
