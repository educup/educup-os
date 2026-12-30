import { LOCALES, registryLocale } from "@agenteschat/i18n/locale";
import { teamExample } from "@agenteschat/ui/support-writing";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/http";
import type { Composer } from "./support-composer";
import type { OpenCase } from "./support-desk";
import { type Question, useSupportAnswer } from "./support-panels";
import { isCustomer, messageKind } from "./support-presentation";
import type { Answer, Task } from "./support-types";
import type { TextFor } from "./support-words";

export const caseActions = ["summarize", "suggest", "investigate"] as const;
export const rewrites = ["shorter", "warmer", "formal"] as const;
export const editingChoices = ["clearer", ...rewrites] as const;
type Action = Task | "translateReply";
type Editable = "translate" | "translateReply" | "draft" | "improve";
type Request = { action: Action; question: Question };
type Result = {
  action: Action;
  name: string;
  text: string;
  clipped?: boolean;
  automatic?: string;
  originalReply?: string;
};
export const forCustomer = (action: Action) =>
  action === "draft" || action === "improve" || action === "translateReply";
const matchCustomer = "Match the language of the latest customer message";
const matchText = "Keep the language of the supplied text";

export function languageChoices(l: TextFor, action: Action, include = true) {
  const list: { value: string; label: string }[] = LOCALES.map(({ code, native }) => ({ value: code, label: native }));
  if (action === "draft")
    list.unshift({ value: "customer", label: l(include ? "customerLanguage" : "instructionLanguage") });
  if (action === "improve") list.unshift({ value: "original", label: l("originalLanguage") });
  return [...list, { value: "other", label: l("otherLanguage") }];
}
export function replyLanguage(locale: string, action: Action) {
  if (action === "draft") return "customer";
  if (action === "improve") return "original";
  return registryLocale(locale) ?? "en";
}
export function assistanceRequest(
  action: Action,
  text: string,
  language: string,
  context: boolean,
  rewrite?: Question["rewrite"],
  example?: string,
): Request {
  const task = action === "translateReply" ? "translate" : action;
  const shareContext = task !== "improve" && task !== "translate" && context;
  const to = language === "customer" ? matchCustomer : language === "original" ? matchText : language.trim();
  return {
    action,
    question: {
      task,
      text: text.trim(),
      language: to,
      shareContext,
      ...(example && task === "draft" && shareContext ? { example } : {}),
      ...(rewrite ? { rewrite } : {}),
    },
  };
}
export function canAsk({ question: q }: Request) {
  return (
    !!q.language &&
    q.language.length <= 64 &&
    q.text.length <= 25000 &&
    (!!q.text || (q.shareContext && q.task !== "mention" && q.task !== "translate" && q.task !== "improve"))
  );
}

export const actionLabel = {
  draft: "aiDraft",
  improve: "aiImprove",
  translateReply: "aiTranslateReply",
  translate: "aiTranslate",
  mention: "aiQuestion",
  summarize: "aiSummarize",
  suggest: "aiSuggest",
  investigate: "aiInvestigate",
} as const;
export const resultLabel = {
  draft: "aiProposed",
  improve: "aiProposed",
  translateReply: "aiProposed",
  translate: "aiTranslated",
  mention: "aiAnswer",
  summarize: "aiSummary",
  suggest: "aiSteps",
  investigate: "aiCauses",
} as const;
export const pendingLabel = {
  draft: "aiThinking",
  improve: "aiEditing",
  translate: "aiTranslating",
  mention: "aiResponding",
  summarize: "aiReading",
  suggest: "aiReading",
  investigate: "aiReading",
} as const;
type Form = {
  action: Editable;
  text: string;
  originalReply?: string;
  language: string;
  custom: string;
  include: boolean;
  rewrite?: Question["rewrite"];
  example?: string;
};
function failureMessage(error?: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409) return "aiStale";
    if (error.status === 403 || error.status === 404) return "aiUnavailable";
    if (error.status === 429) return "aiLater";
  }
  return "aiFailed";
}

function permittedNow(item: OpenCase) {
  return (
    !!item.details && !item.blocked && !item.queue.failed && !item.history.isError && !item.work.isError && !item.newer
  );
}

export function useAssistance(item: OpenCase, composer: Composer, outdated: boolean, locale: string) {
  // The room is keyed by account, permissions, case and version. Keep the result
  // here so opening case details never restarts a request or clears an answer.
  const allowed = item.queue.account.assistant && item.permitted("assist");
  const active = allowed && !outdated && permittedNow(item);
  const { ask, cancel, busy } = useSupportAnswer(item);
  const [result, show] = useState<Result>();
  const [previous, remember] = useState<Result>();
  const [form, edit] = useState<Form>();
  const update = (patch: Partial<Omit<Form, "action" | "originalReply">>) =>
    edit((before) => before && { ...before, ...patch });
  const suggestStyle = active && form?.action === "draft" && form.include;
  const examples = useMemo(
    () => (suggestStyle ? item.parts.filter(teamExample).slice(-10).reverse() : []),
    [suggestStyle, item.parts],
  );
  const example = examples.find((p) => p.id === form?.example);
  const input =
    form &&
    assistanceRequest(
      form.action,
      form.text,
      form.language === "other"
        ? form.custom
        : form.language === "customer" && !form.include
          ? "original"
          : form.language,
      form.include,
      form.rewrite,
      example?.id,
    );
  const [question, write] = useState("");
  const [context, share] = useState(true);
  const [pending, wait] = useState<Request>();
  const [failure, fail] = useState<{ request: Request; message: ReturnType<typeof failureMessage> }>();
  const [replacement, replaced] = useState<{ before: string; after: string }>();
  const inFlight = useRef<Request | undefined>(undefined);
  const prepared = active ? item.latest?.suggestion : undefined;
  const expired = [result, previous].some(
    (r) => r?.automatic && (r.automatic !== prepared?.at || r.text !== prepared?.text),
  );
  const reply = composer.reply;
  const canReply =
    item.permitted("reply") &&
    item.queue.account.canWrite &&
    !(item.details?.ticket && item.details.ticket.category !== "Customer");
  const stop = useCallback(() => {
    cancel();
    inFlight.current = undefined;
    wait(undefined);
    fail(undefined);
  }, [cancel]);
  const home = useCallback(() => {
    stop();
    edit(undefined);
    show(undefined);
    remember(undefined);
  }, [stop]);

  useEffect(() => {
    if (!active || expired) home();
    if (!active) {
      write("");
      replaced(undefined);
    }
  }, [active, expired, home]);
  useEffect(() => {
    if (replacement && (reply.text !== replacement.after || reply.conflict)) replaced(undefined);
  }, [reply.text, reply.conflict, replacement]);
  const preview = () => {
    if (!prepared) return;
    home();
    show({
      action: "draft",
      name: prepared.name,
      text: prepared.text,
      automatic: prepared.at,
      originalReply: reply.text,
    });
  };
  const open = useCallback(
    (action: Editable, text: string) => {
      home();
      edit({
        action,
        text,
        // The operator can still change the reply while editing a copy in the side panel.
        originalReply: action === "improve" || action === "translateReply" ? text : undefined,
        language: replyLanguage(locale, action),
        custom: "",
        include: action === "draft",
      });
    },
    [home, locale],
  );
  const run = async (request: Request) => {
    if (!active || expired || inFlight.current || !canAsk(request)) return;
    inFlight.current = request;
    fail(undefined);
    wait(request);
    try {
      const response: Answer | undefined = await ask(request.question);
      if (inFlight.current !== request || !response) return;
      if (!response.text.trim() || response.task !== request.question.task) {
        fail({ request, message: "aiFailed" });
        return;
      }
      // A private summary is never an earlier version of a customer reply.
      const last = result ?? previous;
      remember(last && forCustomer(last.action) ? last : undefined);
      show({
        action: request.action,
        name: response.name,
        text: response.text,
        clipped: response.clipped,
        originalReply: forCustomer(request.action)
          ? (result?.originalReply ?? previous?.originalReply ?? form?.originalReply ?? reply.text)
          : undefined,
      });
    } catch (error) {
      if (inFlight.current === request) fail({ request, message: failureMessage(error) });
    } finally {
      if (inFlight.current === request) {
        inFlight.current = undefined;
        wait(undefined);
      }
    }
  };
  const quick = (action: (typeof caseActions)[number] | "draft") =>
    run(assistanceRequest(action, "", replyLanguage(locale, action), true));
  const askQuestion = assistanceRequest("mention", question, replyLanguage(locale, "mention"), context);
  const rewrite = (kind: Question["rewrite"]) => {
    if (result && forCustomer(result.action))
      return run(assistanceRequest("improve", result.text, "original", false, kind));
  };
  const revert = () => {
    stop();
    edit(undefined);
    show(previous);
    remember(undefined);
  };
  const translateResult = () => {
    if (!result || !forCustomer(result.action)) return;
    open("translateReply", result.text);
    remember(result);
  };
  const enabled = active && !expired && composer.enabled && !busy && canReply && !reply.conflict;
  const applyReply = () => {
    if (!enabled || !result || !forCustomer(result.action) || reply.text === result.text) return false;
    replaced({ before: reply.text, after: result.text });
    composer.copyToReply(result.text);
    home();
    return true;
  };
  const undo =
    enabled && composer.mode === "reply" && replacement && replacement.after === reply.text
      ? () => {
          composer.edit(replacement.before);
          replaced(undefined);
        }
      : undefined;
  const translate = () => {
    const p = item.parts.findLast(
      (v) => isCustomer(v) && !v.redacted && messageKind(v) === "customer" && !!v.body.trim(),
    );
    open("translate", p?.body ?? "");
  };
  return {
    allowed,
    active,
    prepared,
    preview,
    form,
    example,
    examples,
    input,
    update,
    open,
    home,
    run,
    quick,
    pending,
    failure,
    stop,
    result: expired ? undefined : result,
    previous: expired ? undefined : previous,
    draftChanged: result?.originalReply !== undefined && result.originalReply !== reply.text,
    revert,
    translateResult,
    rewrite,
    question,
    write,
    context,
    share,
    askQuestion,
    reply,
    canReply,
    enabled,
    applyReply,
    draftFromCase: canReply && !!result && caseActions.some((action) => action === result.action),
    undo,
    translate,
  };
}
export type Assistance = ReturnType<typeof useAssistance>;

/** Advice can never submit a panel request. Keep the proposal tied to the
 * selected tool until the operator asks for a separate review. */
export function usePanelAdvice(item: OpenCase, panelId: string, language: string) {
  const agent = useSupportAnswer(item);
  const [tool, select] = useState("");
  const [text, write] = useState("");
  const [include, share] = useState(true);
  const [failed, fail] = useState(false);
  const enabled = item.queue.account.assistant && item.permitted("assist") && permittedNow(item);
  const reset = useCallback(
    (next = "") => {
      agent.cancel();
      select(next);
      write("");
      share(true);
      fail(false);
    },
    [agent.cancel],
  );
  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);
  const request = assistanceRequest("suggest", text, replyLanguage(language, "suggest"), include);
  const ready = enabled && !!tool && !agent.busy && canAsk(request);
  const ask = async () => {
    if (!ready) return;
    fail(false);
    try {
      const answer = await agent.ask({ ...request.question, panel: { id: panelId, tool } });
      if (answer && !answer.text.trim() && !answer.proposal) fail(true);
    } catch {
      fail(true);
    }
  };
  return {
    enabled,
    tool,
    text,
    write,
    include,
    share,
    reset,
    ask,
    ready,
    failed,
    busy: agent.busy,
    answer: enabled ? agent.answer : undefined,
  };
}
