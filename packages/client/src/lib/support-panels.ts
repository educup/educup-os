import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, NetworkError } from "../api/http";
import { type OpenCase, useCaseRead } from "./support-desk";
import { panelFields } from "./support-presentation";
import type { Answer, Decision, Frame, PanelRequest, Placement, Task } from "./support-types";
import type { TextFor, Word } from "./support-words";

export function panelFailure(error: unknown): Word {
  if (error instanceof ApiError) {
    if (error.status === 403 || error.status === 404 || error.status === 401) return "panelUnavailable";
    if (error.status === 409) return "panelOutdated";
    if (error.status === 429) return "panelLater";
    if (error.status === 408 || error.status === 504) return "panelTimeout";
    if (error.status >= 500) return "panelTemporary";
    if (error.code === "invalid_request") {
      switch (error.params?.issue) {
        case "panelMultiple":
        case "panelNoContact":
        case "panelNoEmail":
        case "panelNoId":
        case "panelDeclined":
          return error.params.issue;
      }
    }
  }
  if (error instanceof NetworkError) return "panelTemporary";
  return "panelLoadFailed";
}

export const refreshCaseFor = (issue: Word) =>
  issue === "panelMultiple" || issue === "panelNoContact" || issue === "panelOutdated" || issue === "panelUnavailable";

export function useFrame(item: OpenCase, panel: Placement) {
  const [open, toggle] = useState(panel.load === "onOpen" && !panel.collapsed);
  const [attempt, again] = useState(0);
  const [view, update] = useState<{ frame?: Frame; issue?: Word; contact?: string; slow?: boolean }>({});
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
    let slow: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      clearTimeout(slow);
      clearTimeout(deadline);
    };
    const load = async () => {
      slow = setTimeout(() => update({ contact, slow: true }), 3500);
      deadline = setTimeout(() => {
        controller.abort();
        update({ contact, issue: "panelTimeout" });
      }, 35000);
      try {
        const frame = await read(undefined, controller.signal);
        if (!controller.signal.aborted) update({ frame, contact });
      } catch (error) {
        if (!controller.signal.aborted) update({ issue: panelFailure(error), contact });
      } finally {
        clear();
      }
    };
    // Skip transient selections while the operator arrows through the list.
    // A deliberate expand or refresh should always start immediately.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (attempt === 0) timer = setTimeout(load, 180);
    else void load();
    return () => {
      clearTimeout(timer);
      clear();
      controller.abort();
    };
  }, [read, open, attempt, contact]);
  const readTool = useCallback(
    async (name: string, signal: AbortSignal) => {
      try {
        return (await read(name, signal)).result;
      } catch (e) {
        if (!signal.aborted) update({ issue: panelFailure(e), contact });
        throw e;
      }
    },
    [read, contact],
  );
  const issue: Word | undefined = unlinked
    ? contacts?.length
      ? "panelMultiple"
      : "panelNoContact"
    : view.contact === contact
      ? view.issue
      : undefined;
  const frame = !unlinked && view.contact === contact ? view.frame : undefined;
  const extra = usePanelLookups(open ? frame : undefined, panel, read, contacts?.length);
  return {
    open,
    extra,
    attempt,
    issue,
    slow: view.contact === contact && view.slow,
    frame,
    renew,
    readTool,
    toggle: () => {
      renew();
      toggle((v) => !v);
    },
  };
}
// Additional reads use only the case bindings granted by the server. A response
// belongs to this exact frame. Never cache it across people, refreshes or panels.
function usePanelLookups(
  frame: Frame | undefined,
  panel: Placement,
  read: (tool: string, signal: AbortSignal) => Promise<Frame>,
  contacts?: number,
) {
  const tools = useMemo(() => panel.tools.filter((t) => t.mode === "read" && t.name !== panel.entry), [panel]);
  const [request, select] = useState<{ frame: Frame; name: string }>();
  const [output, show] = useState<{ source: NonNullable<typeof request>; result?: Frame["result"]; issue?: Word }>();
  const current = frame && request?.frame === frame ? tools.find((t) => t.name === request.name) : undefined;
  const lookup = useCallback(
    (name?: string) => {
      show(undefined);
      select(frame && name ? { frame, name } : undefined);
    },
    [frame],
  );
  useEffect(() => {
    if (!current || !request) {
      if (request) {
        select(undefined);
        show(undefined);
      }
      return;
    }
    const source = request;
    if (current.fields.some((f) => ["email", "external", "contact"].includes(f)) && contacts !== 1) {
      show({ source, issue: contacts ? "panelMultiple" : "panelNoContact" });
      return;
    }
    const c = new AbortController();
    const timer = setTimeout(() => {
      c.abort();
      show({ source, issue: "panelTimeout" });
    }, 35000);
    void read(current.name, c.signal)
      .then(
        ({ result }) => {
          if (!c.signal.aborted) show({ source, result });
        },
        (err) => {
          if (!c.signal.aborted) show({ source, issue: panelFailure(err) });
        },
      )
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [request, current, read, contacts]);
  const reply = current && output?.source === request ? output : undefined;
  return { tools, current, lookup, issue: reply?.issue, result: reply?.result };
}
export type PanelLookups = ReturnType<typeof usePanelLookups>;

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function usePanelFields(result: Frame["result"], l: TextFor, time: (stamp: string) => string) {
  const all = useMemo(() => panelFields(result.data, l, time), [result.data, l, time]);
  const [filter, change] = useState({ result, text: "" });
  const text = filter.result === result ? filter.text : "";
  const key = fold(text.trim());
  const fields = useMemo(
    () => (key ? all.filter((v) => fold(v.label + " " + v.value).includes(key)) : all),
    [all, key],
  );
  return {
    fields,
    search: all.length >= 6,
    text,
    update: (text: string) => change({ result, text }),
    empty: !result.content && !all.length,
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
export function useDecisions(item: OpenCase, refreshCase: () => Promise<boolean>) {
  const placements = useCaseRead<Placement[]>(item, "panels");
  const pending = useCaseRead<PanelRequest[]>(item, "panels/activity");
  const [current, inspect] = useState<{ value: Decision; choices: Step[]; name: string }>();
  const [state, report] = useState("");
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);
  const reload = async (issue: Word) => {
    if (refreshCaseFor(issue) && (!(await refreshCase()) || !mounted.current)) return false;
    const [panels, requests] = await Promise.all([placements.refetch(), pending.refetch()]);
    return mounted.current && panels.isSuccess && !(requests.isError && refreshCaseFor(panelFailure(requests.error)));
  };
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
  return { placements, pending, current, state, review, open, submit, pause, reload };
}
export type Decisions = ReturnType<typeof useDecisions>;
export type Question = {
  task: Task;
  text: string;
  language: string;
  shareContext: boolean;
  example?: string;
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
