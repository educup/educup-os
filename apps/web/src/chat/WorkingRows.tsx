import { WebSites } from "@/components/WebSites";

("use no memo");

// Not compiled by React Compiler: `useWorkView` reads the live store and refs while rendering.

import {
  consultsIn,
  type LiveRun,
  type Message as MessageType,
  runsInChannel,
  TYPING_LINGER_MS,
  typingIn,
  useConsultations,
  useFollowUps,
  usesBrowser,
  type WaitingItem,
} from "@agenteschat/client";
import {
  type ActivityEntry,
  barConsultTime,
  barEntries,
  barFaces,
  bothAtIt,
  consultDetails,
  type EntryConsult,
  lineStep,
  runElapsed,
  someoneTypes,
  waitsForWords,
} from "@agenteschat/client/lib/activity";
import { returnsHere } from "@agenteschat/client/lib/agent-work";
import { consultsForLine } from "@agenteschat/client/lib/consult-group";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { type WorkBelow, worksBelow } from "@agenteschat/client/lib/long-work";
import type { ConversationWait } from "@agenteschat/client/lib/waiting";
import { barApp, barStep, type ToolLine } from "@agenteschat/client/lib/work";
import { AvatarStack, Button, MessageLookContext, onScreenNow } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { type RefObject, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { requestBrowserCard } from "@/components/browser/open";
import { useChannelActions } from "@/components/channel-actions";
import { CodePanel, lastCodeCall } from "@/components/LiveCode";
import { useOrg } from "@/components/org-context";
import { askOf, type PendingAsk, WaitMark } from "@/components/RequestCard";
import { ReturnLine } from "@/components/ReturnLine";
import { useCallLogo } from "@/components/ToolCalls";
import { WaitingLine } from "@/components/WaitingLine";
import { BarPhrase, BarStep, ConsultClock, TypingMark } from "@/components/WorkingLine";
import { useDirectory } from "@/hooks/useDirectory";
import { useAgentLines } from "@/hooks/usePresence";
import { secondClock } from "@/hooks/useSecond";
import { TYPED_VALUES } from "@/i18n";
import { Trans } from "@/i18n/Trans";
import { useLiveStore, useStreams } from "@/realtime/context";

/** Where the people and agents at work here are read from: the conversation's view, for the tail and the bar alike. */
interface WorkHere {
  channelId: string;
  /** A thread view: who types there (null: who types in the conversation itself). */
  threadId: string | null;
  /** Which runs belong here (a thread view shows only its own). */
  visible?: { current: (r: { threadId: string | null; provisional?: boolean }) => boolean };
  /** Every request waiting for the viewer here, in view or not: a hand-off whose agent asks them says so. */
  pendingAsks: readonly PendingAsk[];
  /** Runs whose questions a block near the end shows (`ConsultGroup`): the line doesn't say them again. */
  consultBlocks: ReadonlySet<string>;
  /** Hand-offs whose line under the reply that handed them is on screen: it says them, with its own Ver. */
  handoffsInView: ReadonlySet<string>;
  /** The conversation's messages: the long works among them whose card is further up (`worksBelow`). */
  messages: readonly MessageType[];
}

/** What a row may read of the conversation at work, as it is now. */
interface WorkAt {
  runs: LiveRun[];
  /** Long work whose card what came after pushed up (ADR 0121): the last row speaks for it too. */
  works: WorkBelow[];
  /** The agents, in the order the working row says them (`barEntries`: one asking another first, then those at work). */
  entries: ActivityEntry[];
  /** The people typing or recording, for the line above the composer; each stays `TYPING_LINGER_MS` past their frame. */
  people: ActivityEntry[];
  now: number;
}

/**
 * What a row shows of who is at work here (`read`: plain data), drawn again only when that changes. An agent at work
 * sends many events (each call, what a command prints) and most change nothing a row says. While someone is at it the
 * second's clock is read too, for what comes with time; with nobody at it nothing ticks.
 */
function useWorkView<T>(
  { channelId, threadId, visible, pendingAsks, consultBlocks, handoffsInView, messages }: WorkHere,
  read: (at: WorkAt) => T,
): T {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const store = useLiveStore();
  const consultList = useConsultations(org.id, channelId).data;
  const agentLines = useAgentLines();
  const here = (r: { threadId: string | null; provisional?: boolean }) => visible?.current(r) ?? true;
  const look = () => {
    const state = store.get();
    const now = secondClock.now();
    const all = runsInChannel(state.streams, channelId).filter(here);
    const runs = all.filter((r) => r.status !== "failed");
    const works = worksBelow(t, messages, threadId, all, (id) => state.streams.aside?.[id]);
    // An agent asking another one: "Dev está perguntando ao Infra… 0:12" (its run pauses meanwhile).
    const heard = consultsIn(state.consults, channelId, now).filter(here);
    // A reply near the end shows its questions with where each is and its clock: the asker's own work stays here. Work
    // handed off (ADR 0095 addendum) stays for as long as it is out, wherever its divider is. Neither shows here while
    // its work's line under the reply that handed it is on screen: that line says the same with its own Ver. One whose
    // card waits on the reader stays, since its Ver goes to that card.
    const consults = [
      ...consultsForLine(
        heard.filter((c) => c.kind !== "note"),
        consultBlocks,
      ),
      ...heard.filter((c) => c.kind === "note"),
    ]
      .map((c) => ({
        ...c,
        ...consultDetails(
          c,
          consultList ?? [],
          (id, run) => askOf(pendingAsks, id, run)?.on ?? null,
          (id) => lineStep(t, agentLines.get(id)),
        ),
      }))
      .filter((c) => c.yours || !c.id || !handoffsInView.has(c.id));
    const typing = state.typing[channelId] ?? {};
    const ids = typingIn({ [channelId]: typing }, channelId, now - TYPING_LINGER_MS, me.user.id, threadId);
    const agentName = (id: string) => dir.liveAgentName(id) ?? t("channel.unknownAgent");
    const personName = (id: string) => dir.memberById.get(id)?.name;
    return {
      view: read({
        runs,
        works,
        entries: barEntries([...works, ...runs], [], agentName, personName, consults),
        people: barEntries([], ids, agentName, personName),
        now,
      }),
      moves:
        runs.length > 0 ||
        works.length > 0 ||
        heard.length > 0 ||
        Object.values(typing).some((frame) => frame.until > now - TYPING_LINGER_MS),
    };
  };
  const looks = useRef(look);
  looks.current = look;
  const kept = useRef<{ said: string; view: T } | null>(null);
  const shown = useCallback(() => {
    const { view } = looks.current();
    const said = JSON.stringify(view);
    if (kept.current?.said !== said) kept.current = { said, view };
    return kept.current.view;
  }, []);
  const follow = useCallback(
    (tell: () => void) => {
      let stopClock: (() => void) | null = null;
      const clock = () => {
        const { moves } = looks.current();
        if (moves) stopClock ??= secondClock.subscribe(heard);
        else {
          stopClock?.();
          stopClock = null;
        }
      };
      const heard = () => {
        clock();
        tell();
      };
      clock();
      const off = store.subscribe(heard);
      return () => {
        off();
        stopClock?.();
      };
    },
    [store],
  );
  return useSyncExternalStore(follow, shown, shown);
}

/** The app an agent is in, as its mark needs it: the call's line without what it got and printed. */
type AppIn = Pick<ToolLine, "tool" | "kind" | "app" | "service" | "icon">;

/** One agent's question or hand-off still out, when it is the only one at it. */
const askingAlone = (entries: ActivityEntry[]): EntryConsult | undefined => {
  const agents = entries.filter((e) => e.type === "agent");
  const [lead] = agents;
  return agents.length === 1 && lead?.consult?.status === "asking" ? lead.consult : undefined;
};

const TIMED: ReadonlySet<string> = new Set(["thinking", "queued", "running"]);

/** What the working row says. The time, the step and the app are one agent's: with several, it can't say whose. */
function lineOf(t: TFunction, locale: string, { runs, works, entries, now }: WorkAt) {
  const agents = entries.filter((e) => e.type === "agent");
  const [lead] = agents;
  const only = agents.length === 1 && lead && !lead.consult ? lead.id : null;
  const work = works.find((r) => r.agentId === only);
  const solo = work ?? runs.find((r) => r.agentId === only);
  const app = solo ? barApp(solo, now) : null;
  return {
    entries,
    soloId: solo?.runId ?? null,
    step: solo && lead ? barStep(t, solo, locale, now, lead.name) : null,
    // Its time, while that run is the one at work ("" before its first minute).
    elapsed: solo && TIMED.has(solo.status) ? (runElapsed(t, solo, now) ?? "") : null,
    app: app ? { tool: app.tool, kind: app.kind, app: app.app, service: app.service, icon: app.icon } : null,
    consultTime: barConsultTime(locale, askingAlone(entries), now),
    /** The agent at work in its browser. */
    browsing: runs.find((r) => usesBrowser(r) && waitsForWords(r))?.agentId ?? null,
    // From its first command until its reply. Long work's is in its card.
    hasCode: Boolean(solo && !work && lastCodeCall(solo)),
    /** The card of the long work at work: its task, its latest steps and its Stop. */
    workCard: work?.anchorId ?? null,
  };
}

/** Its loops stand still while it is scrolled out of view, as the faces' auras do (`data-paused`). */
function usePausedOffScreen(ref: RefObject<HTMLElement | null>, drawn: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!drawn || !el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      const on = onScreenNow(entries);
      if (on !== undefined) el.dataset.paused = on ? "" : "true";
    });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, drawn]);
}

function WorkingSites({ runId }: { runId: string }) {
  const run = useStreams((s) => s.runs[runId]);
  return run ? <WebSites run={run} /> : null;
}

/** The last code an agent at work ran, with what it prints as it comes. */
function WorkingCode({ runId }: { runId: string }) {
  const run = useStreams((s) => s.runs[runId]);
  const code = run && lastCodeCall(run);
  if (!code) return null;
  return (
    <div className="working-tail__code">
      <CodePanel code={code.code} output={code.output} live={code.running} header={code.code.language} />
    </div>
  );
}

/**
 * The bar right above the composer: what waits on the reader (a request out of view, what waits on them here with no
 * card loaded) and, while nobody works, the soonest return (ADR 0037 addendum). Who works and what they do is the
 * conversation's last row (`WorkingTail`), as a reply on its way, with the code it runs.
 */
export function ActivityBar({
  asks,
  waitingTitle,
  onSeeAsk,
  waiting,
  onSeeWaiting,
  member,
  ...here
}: WorkHere & {
  /** Requests waiting for the viewer out of view: the bar says the first one. */
  asks: PendingAsk[];
  /** The work the first request belongs to, by its name (`questionWorkTitle`); null: the request's own words. */
  waitingTitle: string | null;
  /** "Ver" on a request: scrolls to it and lights it up. */
  onSeeAsk: (id: string) => void;
  /** Requests whose card is outside the loaded messages. */
  waiting: ConversationWait[];
  /** Open the selected card in its own conversation. */
  onSeeWaiting: (item: WaitingItem) => void;
  /** The reader is in this conversation (may answer here). */
  member: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const { channelId, threadId } = here;
  // The returns agents set here (a thread's own, else the main timeline's): the bar holds them while nobody works.
  const returns = returnsHere(useFollowUps(org.id, channelId).data, threadId);
  const { working, people } = useWorkView(here, ({ entries, people }) => ({ working: entries.length > 0, people }));
  // A request waiting for you, out of view: the bar says that instead (waiting beats working).
  const ask = asks[0];
  const askName = ask ? (dir.agentName(ask.agentId) ?? t("channel.unknownAgent")) : "";
  if (member && !ask && waiting.length) return <WaitingLine items={waiting} onSee={onSeeWaiting} />;
  // People typing or recording: their words and marks, no faces (the agents' working row is the agents' own).
  const typing = !ask && people.length > 0;
  // Nobody at work and nothing waiting on the reader: the soonest return rests in the same box (ADR 0037 addendum).
  const rest = !ask && !typing && !working && returns.length > 0;
  return (
    <div
      className="ac-typing"
      aria-live="polite"
      data-active={Boolean(ask)}
      data-typing={typing || undefined}
      data-rest={rest || undefined}
      data-ask={ask ? true : undefined}
    >
      {ask && (
        <>
          <span className="ac-typing__avatars" aria-hidden="true">
            <span className="ac-typing__tok">
              <AgentAvatar agentId={ask.agentId} size="xs" name={askName} state="waiting" />
            </span>
          </span>
          <WaitMark />
          <span className="ac-typing__text">
            {/* What it asks is the agent's or a person's own text: shown as written, never read as markup. */}
            {waitingTitle ? (
              <>
                <b>{askName}</b> · {waitingTitle}
              </>
            ) : (
              <Trans
                i18nKey={`ask.bar.${ask.kind}` as const}
                values={{ name: askName, what: ask.what }}
                components={{ b: <b /> }}
                {...TYPED_VALUES}
              />
            )}
          </span>
          {asks.length + waiting.length > 1 && (
            <span className="ac-typing__more">{t("ask.bar.more", { count: asks.length + waiting.length - 1 })}</span>
          )}
          <span className="ac-typing__sep" aria-hidden="true" />
          <Button variant="bare" className="ac-typing__see" onClick={() => onSeeAsk(ask.id)}>
            {waitingTitle ? t("work.viewQuestion") : t("ask.bar.see")}
          </Button>
        </>
      )}
      {typing && (
        <>
          {someoneTypes(people) && !bothAtIt(people) && <TypingMark />}
          <span className="ac-typing__text">
            <BarPhrase entries={people} />
          </span>
        </>
      )}
      {rest && <ReturnLine returns={returns} channelId={channelId} canAnswer={member} />}
    </div>
  );
}

/**
 * The conversation's last row while an agent works here, as a reply on its way (the phone's working line is the same):
 * the agent at work in its face's column, in its aura, with the app it is in now as a mark on the face's corner
 * (`barApp`), then one line that says only what it does now ("Nina consultando o Email · 12 s"), a light running
 * across its words. No stop (the composer's is there) and no trail of what it did: its reply's block shows that once
 * it posts. With several at work the line says them all and their faces stand as one group in that column, each a
 * little over the one before it in its own aura. Only
 * agents: people typing are the line above the composer (`ActivityBar`). A question or hand-off out keeps its own
 * phrase, time and "Ver". Long work whose card is further up has its "Ver" too, to that card (`worksBelow`).
 */
export function WorkingTail({ onSeeAsk, ...here }: WorkHere & { onSeeAsk: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const look = useContext(MessageLookContext);
  const { entries, soloId, step, elapsed, app, consultTime, browsing, hasCode, workCard } = useWorkView(here, (at) =>
    lineOf(t, i18n.language, at),
  );
  const lead = entries.find((e) => e.type === "agent");
  // One agent's question or hand-off still out (ADR 0095 addendum): the consulted agent's state, its time, and "Ver",
  // which opens their talk (or, when its card waits on me, goes to the card). No stop: that is theirs.
  const consult = askingAlone(entries);
  const consultAsk = consult?.yours ? askOf(here.pendingAsks, consult.to, consult.toRun) : null;
  const actions = useChannelActions();
  const openTalk = actions?.openConsultation;
  const seeConsult = consultAsk
    ? () => onSeeAsk(consultAsk.ask.id)
    : consult?.id && openTalk
      ? () => openTalk(consult.id as string)
      : undefined;
  const jumpTo = actions?.jumpTo;
  const seeWork = workCard && step !== null && jumpTo ? () => jumpTo(workCard) : undefined;
  const see = seeConsult ?? seeWork;
  const consultTip =
    consult?.kind === "note" && lead
      ? t("chat.consult.handedOff", { to: consult.toName, from: lead.name, context: agentGrammar(lead.name).context })
      : undefined;
  // An agent working in its browser: the row says so, and a click opens its browser card in the conversation.
  const openBrowser = browsing ? () => requestBrowserCard({ agentId: browsing }) : undefined;
  // "See code" stays between two commands (and the code stays open, showing the last one), or the row would change under
  // the pointer each time.
  const [codeOpenFor, setCodeOpenFor] = useState<string | null>(null);
  const codeOpen = hasCode && codeOpenFor === soloId;
  const row = useRef<HTMLDivElement>(null);
  usePausedOffScreen(row, entries.length > 0);
  if (entries.length === 0) return null;
  // The face's column holds whoever does the work, in its aura while it works: the agent at work, or the one a
  // question or hand-off went to (its own wait holds it still). The line names both and never repeats a face: the
  // others in its group are the others at it.
  const worker = consult ? { id: consult.to, name: consult.toName } : lead;
  const atWork = consult ? !consult.yours && !consult.wait : Boolean(lead);
  const faces = barFaces(entries).filter((e) => e !== lead);
  // Compacta's rows have small faces (18): its faces take that size, on the rows' columns (`chat/looks.css`).
  const size = look?.style === "compact" ? "xs" : undefined;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the globe button inside is the keyboard way; the row is a bigger target
    // biome-ignore lint/a11y/useKeyWithClickEvents: same
    <div
      ref={row}
      className="working-tail"
      data-browser={openBrowser ? true : undefined}
      data-several={faces.length > 0 ? true : undefined}
      onClick={
        openBrowser
          ? (e) => {
              // Its own buttons keep their job.
              if ((e.target as HTMLElement).closest("button, [role=dialog]")) return;
              openBrowser();
            }
          : undefined
      }
    >
      <div className="working-tail__face" aria-hidden="true">
        {worker && (
          <span className="working-tail__who">
            <AvatarStack framed>
              <AgentAvatar
                key={worker.id}
                agentId={worker.id}
                name={worker.name}
                size={size}
                state={atWork ? (consult ? "thinking" : "writing") : consult?.yours ? "waiting" : "idle"}
              />
              {faces.map((e) => (
                <AgentAvatar key={e.id} agentId={e.id} name={e.name} size={size} state="writing" />
              ))}
            </AvatarStack>
            {app && <WorkingApp key={app.service ?? app.app} app={app} />}
          </span>
        )}
      </div>
      <div className="working-tail__body">
        <div
          className="ac-typing working-tail__line"
          aria-live="polite"
          data-active="true"
          data-consult={consult ? (consult.yours ? "you" : consult.wait ? "wait" : "work") : undefined}
        >
          {/* What it says, wrapping whole pieces when short of room; its globe and "Ver" end the line, never wrapped
              away alone. */}
          <span className="working-tail__words">
            {/* The phrase turns: the old one leaves upward, the new one comes from below. Names in ink. */}
            <span className="ac-typing__text" title={consultTip}>
              {step !== null && lead ? <BarStep name={lead.name} step={step} /> : <BarPhrase entries={entries} />}
            </span>
            {/* Its time right after its words. */}
            {elapsed !== null && (
              <span className="run-tail">
                <span className="run-tail__clock ac-num">{elapsed}</span>
              </span>
            )}
            {hasCode && (
              <>
                <span className="ac-typing__sep" aria-hidden="true" />
                <Button
                  variant="bare"
                  className="ac-typing__see"
                  aria-expanded={codeOpen}
                  onClick={() => setCodeOpenFor(codeOpen ? null : soloId)}
                >
                  {t(codeOpen ? "code.hide" : "code.see")}
                </Button>
              </>
            )}
            <ConsultClock entries={entries} />
            {consultTime && <span className="ac-typing__elapsed ac-num">{consultTime}</span>}
          </span>
          {openBrowser && (
            <Button
              size="sm"
              variant="ghost"
              icon="globe"
              iconOnly
              className="ac-typing__browser"
              aria-label={t("browser.watch.title")}
              title={t("browser.watch.open")}
              onClick={openBrowser}
            />
          )}
          {see && (
            <>
              <span className="ac-typing__sep" aria-hidden="true" />
              <Button variant="bare" className="ac-typing__see" onClick={see}>
                {t("run.strip.see")}
              </Button>
            </>
          )}
        </div>
        {step !== null && soloId && <WorkingSites runId={soloId} />}
        {codeOpen && soloId && <WorkingCode runId={soloId} />}
      </div>
    </div>
  );
}

/**
 * The app an agent is in now (`barApp`), as a mark on its face's corner: the app's logo on a small tile, popping in
 * when the app changes and staying through a burst of calls. Its name is in the line beside it.
 */
function WorkingApp({ app }: { app: AppIn }) {
  const logoOf = useCallLogo();
  return (
    <span className="working-tail__app" title={app.app}>
      {logoOf(app)}
    </span>
  );
}
