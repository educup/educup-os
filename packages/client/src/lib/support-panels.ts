import { useCallback, useEffect, useRef, useState } from "react";
import { type OpenCase, useCaseRead } from "./support-desk";
import type { Answer, Decision, Frame, PanelRequest, Placement, Task } from "./support-types";

export function useFrame(item: OpenCase, panel: Placement) {
  const [open, toggle] = useState(panel.load === "onOpen" && !panel.collapsed);
  const [attempt, again] = useState(0);
  const [view, update] = useState<{ frame?: Frame; error?: unknown; contact?: string }>({});
  const bound = panel.tools
    .find((t) => t.name === panel.entry)
    ?.fields.some((f) => ["contact", "email", "external"].includes(f));
  const contacts = item.details?.contacts;
  const contact = bound ? (contacts?.length === 1 ? contacts[0] : undefined) : "";
  const unlinked = contact === undefined;
  const { query, api } = item;
  const { id, revision } = panel;
  const read = useCallback(
    async (tool: string | undefined, signal: AbortSignal) => {
      const frame = await api.get<Frame>("panels/open", { ...query, panelId: id, revision, tool }, signal);
      signal.throwIfAborted();
      return frame;
    },
    [query, api, id, revision],
  );
  const renew = () => {
    update({});
    again((v) => v + 1);
  };
  useEffect(() => {
    if (!open || contact === undefined) return;
    const controller = new AbortController();
    const load = () =>
      read(undefined, controller.signal)
        .then((frame) => {
          if (!controller.signal.aborted) update({ frame, contact });
        })
        .catch((error) => {
          if (!controller.signal.aborted) update({ error, contact });
        });
    // Skip transient selections while the operator arrows through the list.
    // A deliberate expand or refresh should always start immediately.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (attempt === 0) timer = setTimeout(load, 180);
    else void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [read, open, attempt, contact]);
  const readTool = useCallback(
    async (name: string, signal: AbortSignal) => {
      try {
        return (await read(name, signal)).result;
      } catch (e) {
        if (!signal.aborted) update({ error: e, contact });
        throw e;
      }
    },
    [read, contact],
  );
  return {
    open,
    attempt,
    unlinked,
    frame: !unlinked && view.contact === contact ? view.frame : undefined,
    error: !unlinked && view.contact === contact ? view.error : undefined,
    renew,
    readTool,
    toggle: () => {
      renew();
      toggle((v) => !v);
    },
  };
}
export type Step = "approve" | "execute" | "request" | "cancel";
export const decisionSteps = (d: Decision, canCancel: boolean): Step[] => {
  if (d.token) return ["request"];
  const choices: Step[] = [];
  if (!d.mine && d.state === "requested") choices.push("approve");
  if (d.mine && d.state === "approved") choices.push("execute");
  if (canCancel) choices.push("cancel");
  return choices;
};
export function useDecisions(item: OpenCase) {
  const placements = useCaseRead<Placement[]>(item, "panels");
  const pending = useCaseRead<PanelRequest[]>(item, "panels/activity");
  const [current, inspect] = useState<{ value: Decision; choices: Step[]; name: string }>();
  const [state, report] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const pause = () => {
    active.current?.abort();
    active.current = null;
    inspect(undefined);
  };
  const review = async (panel: Placement, tool: string, proposal?: string) => {
    pause();
    report("");
    const ctx = new AbortController();
    active.current = ctx;
    const value = await item.api.post<Decision>(
      "panels/review",
      { panelId: panel.id, revision: panel.revision, tool, proposal },
      item.query,
      ctx.signal,
    );
    if (!ctx.signal.aborted) inspect({ value, choices: decisionSteps(value, false), name: panel.name });
  };
  const open = async (row: PanelRequest) => {
    pause();
    report("");
    const ctx = new AbortController();
    active.current = ctx;
    const value = await item.api.get<Decision>("panels/inspect", { ...item.query, id: row.id }, ctx.signal);
    if (!ctx.signal.aborted) inspect({ value, choices: decisionSteps(value, row.canCancel), name: row.name });
  };
  const submit = async (step: Step) => {
    if (!current?.choices.includes(step)) return;
    const { value } = current;
    pause();
    const ctx = new AbortController();
    active.current = ctx;
    try {
      const body = step === "request" ? { step, token: value.token } : { step, id: value.id };
      const decision = await item.api.post<{ state: string }>("panels/decision", body, item.query, ctx.signal);
      if (!ctx.signal.aborted) report(decision.state);
    } finally {
      if (!ctx.signal.aborted) await pending.refetch();
    }
  };
  return { placements, pending, current, state, review, open, submit, pause };
}
export type Decisions = ReturnType<typeof useDecisions>;
export type Question = {
  task: Task;
  text: string;
  language: string;
  shareContext: boolean;
  rewrite?: "shorter" | "warmer" | "formal";
  panel?: { id: string; tool: string };
};
export function useSupportAnswer({ api, query }: OpenCase) {
  const [answer, save] = useState<Answer>();
  const [busy, wait] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const cancel = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    wait(false);
    save(undefined);
  }, []);
  const ask = async (v: Question) => {
    cancel();
    const c = new AbortController();
    controller.current = c;
    wait(true);
    try {
      const result = await api.post<Answer>("assistant", v, query, c.signal);
      if (!c.signal.aborted) {
        save(result);
        return result;
      }
    } catch (e) {
      if (!c.signal.aborted) throw e;
    } finally {
      if (!c.signal.aborted) wait(false);
    }
  };
  return { answer, busy, cancel, ask };
}
