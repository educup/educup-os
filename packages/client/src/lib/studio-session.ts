import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Bundle,
  type Client,
  type Draft,
  openEmbedded,
  type Preview,
  type RecordApp,
  refOf,
  type Session,
  type Values,
} from "./studio-data";
import { type Ask, hostBridge } from "./studio-frame";

/** A session belongs to exactly one browser view. Refetching catalog metadata may reuse
 * this view, but changing revision, user, workspace or unmounting always closes it. */
export function useApplication(c: Client, app: RecordApp, base: string, preview?: Draft) {
  const { appId, releaseId } = app;
  const [attempt, setAttempt] = useState(0);
  const identity = [c.orgId, c.userId, appId, releaseId, base, preview?.draftId, preview?.head, attempt].join(":");
  const [state, update] = useState<{
    identity: string;
    session?: Session;
    bundle?: Bundle;
    expired?: boolean;
    error?: unknown;
  }>();
  const stable = useRef({ app, preview });
  stable.current = { app, preview };
  const visible = state?.identity === identity ? state : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let live: Session | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const { preview: draft, app: entry } = stable.current;
      if (draft) {
        const data = await c.call<Preview>("preview", refOf(draft), signal);
        if (!signal.aborted) update({ identity, bundle: data.bundle });
        return;
      }
      const session = await openEmbedded(c, entry, base, signal);
      if (signal.aborted) {
        await session.close();
        return;
      }
      live = session;
      update({ identity, session, bundle: session.bundle });
      const remaining = Date.parse(session.expiresAt) - Date.now();
      timer = setTimeout(
        () => {
          if (!signal.aborted) update({ identity, expired: true });
          void session.close();
          live = undefined;
        },
        Math.max(0, remaining),
      );
      void c.call("prefer", { appId, opened: true }).catch(() => {});
    };
    void load().catch((error) => {
      if (!signal.aborted) update({ identity, error });
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
      void live?.close();
    };
  }, [c, base, identity, appId]);
  return { identity, ...visible, refresh: () => setAttempt((v) => v + 1) };
}
export function useFrameControls(c: Client, session: Session | undefined, send: (message: Values) => void) {
  const [receipt, review] = useState<string>();
  const [ask, setAsk] = useState<Ask>();
  const [notice, setNotice] = useState(false);
  const [full, screen] = useState(false);
  const pending = useRef<Ask | null>(null);
  const channel = useRef<ReturnType<typeof hostBridge> | null>(null);
  const bridge = useMemo(() => ({ receive: (raw: unknown) => channel.current?.receive(raw) }), []);
  useEffect(() => {
    const current = hostBridge(
      c,
      session,
      {
        approve: review,
        screen,
        notice: () => setNotice(true),
        ask: (request, review) =>
          new Promise((resolve) => {
            if (pending.current) {
              resolve(null);
              return;
            }
            const prompt: Ask = {
              request,
              review,
              decide: (ids) => {
                if (pending.current !== prompt) return;
                pending.current = null;
                setAsk(undefined);
                resolve(ids);
              },
            };
            pending.current = prompt;
            setAsk(prompt);
          }),
      },
      send,
    );
    channel.current = current;
    return () => {
      current.close();
      channel.current = null;
      pending.current?.decide(null);
      pending.current = null;
    };
  }, [c, session, send]);
  return { bridge, receipt, review, ask, notice, clear: () => setNotice(false), full, screen };
}
