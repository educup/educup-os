import { useTeam } from "@agenteschat/client";
import {
  type ActivitySource,
  describeActivity,
  needsLinkedActivity,
  useLinkedActivity,
} from "@agenteschat/client/lib/support-activity";
import { useAssistance } from "@agenteschat/client/lib/support-assistance";
import { type Composer, type DraftShelf, useComposer } from "@agenteschat/client/lib/support-composer";
import {
  type OpenCase,
  publicText,
  type Queue,
  refreshCurrentCase,
  successor,
  unresolvedFields,
  useCase,
  useMessageCopy,
  useReview,
} from "@agenteschat/client/lib/support-desk";
import {
  isBot,
  isCustomer,
  messageKind,
  nextDeadline,
  sender,
  timelineRows,
} from "@agenteschat/client/lib/support-presentation";
import {
  type FileToSend,
  type Mode,
  modes,
  type Part,
  type Row,
  type Summary,
  type Target,
} from "@agenteschat/client/lib/support-types";
import { localZone } from "@agenteschat/client/lib/support-words";
import { useWriting } from "@agenteschat/client/lib/support-writing";
import {
  Avatar,
  Button,
  CloseButton,
  Disclosure,
  Field,
  Icon,
  Input,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  MoreMenu,
  Textarea,
  useDelayed,
} from "@agenteschat/ui";
import { hasRight } from "@agenteschat/ui/support-access";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LoadingConversation, LoadingLine, LoadingList } from "@/components/Loading";
import { useDrawnInTurn } from "@/hooks/useDrawnInTurn";
import { useNow } from "@/hooks/useNow";
import { useToast } from "@/lib/toast";
import { ActionDialog, Library, LinkDialog } from "./Actions";
import { Assistant } from "./Assistant";
import {
  Alert,
  Bar,
  External,
  Highlight,
  identified,
  Line,
  Modal,
  More,
  Options,
  Stack,
  useAction,
  useLabels,
} from "./common";
import { CaseDetails, Inspector } from "./Details";
import { NewConversation } from "./Recipients";
import { OperationReview } from "./Review";

function EmailFromText({ queue, text, close }: { queue: Queue; text: string; close: () => void }) {
  const review = useReview(queue.api, "email-copy");
  return (
    <>
      <NewConversation queue={queue} copiedText={text} close={close} review={review} />
      <OperationReview control={review} finished={() => void queue.query.refetch()} />
    </>
  );
}

import { binding, commandFor, shortcuts } from "./shortcuts";
import { FormatToggle, Formatting } from "./Writing";

type Command = (typeof shortcuts)[number][0];
type DialogName = "actions" | "snooze" | "macros" | "articles" | "help" | "links";
type Props = {
  queue: Queue;
  target: Target;
  shelf: DraftShelf;
  newer: boolean;
  refresh: () => Promise<Target | undefined>;
  open: (v?: Target) => void;
  find: () => void;
  details: boolean;
  focus: "case" | "details";
  jump: (v: "case" | "details") => void;
  resize: ReactNode;
};
function RoomIdentity({ data, customer, back }: { data?: Summary; customer?: string | null; back: () => void }) {
  const { l } = useLabels();
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        title={l("back")}
        aria-label={l("back")}
        icon="chevronLeft"
        onClick={back}
      />
      <div className="sd-identity">
        {data ? (
          <>
            <strong className="sd-clamp" title={data.title}>
              {customer || data.title || data.externalId}
            </strong>
            <small className="sd-clamp" title={data.title}>
              {customer && data.title && data.title !== customer ? data.title : data.channel} · {data.externalId}
            </small>
          </>
        ) : (
          <LoadingLine width="9em" />
        )}
      </div>
    </>
  );
}
/** Keep the back control, identity and pane gutters in place through both lookups. */
export function LoadingRoom({ details, back, row }: { details: boolean; back: () => void; row?: Row }) {
  const { l } = useLabels();
  return (
    <>
      <section className="sd-room" aria-busy="true" aria-label={l("conversation")}>
        <header className="sd-tools sd-room-head">
          <div className="sd-room-title">
            <RoomIdentity data={row} customer={row?.customer} back={back} />
          </div>
          <div className="sd-case-facts" aria-hidden="true">
            <LoadingLine width="7em" />
          </div>
        </header>
        <div className="sd-history">
          <LoadingConversation />
        </div>
      </section>
      {details && (
        <div className="sd-side" aria-hidden="true">
          <div className="sd-side-scroll">
            <LoadingList count={4} avatar={false} />
          </div>
        </div>
      )}
    </>
  );
}

function History({
  timeline,
  chat,
  busy,
  children,
}: {
  timeline: RefObject<HTMLElement | null>;
  chat: boolean;
  busy: boolean;
  children: ReactNode;
}) {
  const { l } = useLabels();
  const stream = useRef<HTMLDivElement>(null);
  // Draw the variable-height messages together when idle. Drawing them
  // individually moves the end after each batch and restarts the idle timer.
  useDrawnInTurn(timeline, ".sd-stream");
  useLayoutEffect(() => {
    const viewport = timeline.current;
    const messages = stream.current;
    if (!viewport || !messages) return;
    // Keep the first visible message in place as text wraps and deferred rows
    // above it reach their full height. Measure the row boxes, never their text.
    let reading: { row: Element; offset: number } | undefined;
    let height = viewport.clientHeight;
    const track = () => {
      if (!viewport.clientHeight) return;
      const bottom = viewport.scrollHeight - viewport.scrollTop;
      // A resize can send a scroll event before the observer measures the new height.
      if (bottom <= viewport.clientHeight + 2 || (!reading && Math.abs(bottom - height) <= 2)) {
        reading = undefined;
        return;
      }
      const top = viewport.getBoundingClientRect().top;
      const rows = messages.children;
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const row = rows[mid];
        if (row && row.getBoundingClientRect().bottom <= top) lo = mid + 1;
        else hi = mid;
      }
      const row = rows[lo];
      reading = row ? { row, offset: row.getBoundingClientRect().top - top } : undefined;
    };
    const follow = () => {
      height = viewport.clientHeight;
      if (!height) return;
      if (!reading) {
        viewport.scrollTop = viewport.scrollHeight;
        return;
      }
      if (!messages.contains(reading.row)) return track();
      const row = reading.row.getBoundingClientRect();
      const shift = row.top - viewport.getBoundingClientRect().top - Math.max(reading.offset, 1 - row.height);
      if (Math.abs(shift) >= 1) viewport.scrollTop += shift;
    };
    // Opening a change is a deliberate move away from the bottom. Keep its
    // heading visible as the disclosure and any linked details settle.
    const anchor = (e: MouseEvent) => {
      const row = e.target instanceof Element && e.target.closest(".sd-activity-group > summary, .sd-change > summary");
      if (!row || !messages.contains(row)) return;
      const offset = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      reading = { row, offset: Math.max(0, Math.min(offset, viewport.clientHeight / 3)) };
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(viewport);
    observer.observe(messages);
    messages.addEventListener("click", anchor, true);
    viewport.addEventListener("scroll", track, { passive: true });
    return () => {
      messages.removeEventListener("click", anchor, true);
      viewport.removeEventListener("scroll", track);
      observer.disconnect();
    };
  }, [timeline]);
  return (
    <section
      className="sd-history"
      ref={timeline}
      aria-label={l(chat ? "chat" : "history")}
      aria-busy={busy}
      data-chat={chat}
    >
      <div className="sd-stream" ref={stream}>
        {children}
      </div>
    </section>
  );
}

export function CaseRoom({ queue: q, target, shelf, newer, refresh, open, find, details, focus, jump, resize }: Props) {
  const item = useCase(q, target);
  const toast = useToast();
  const composer = useComposer(item, shelf);
  const { l, time, shortTime, show, message, locale } = useLabels();
  const now = useNow(60_000);
  const [dialog, display] = useState<DialogName>();
  const [text, setText] = useState("");
  const stopPreview = () => setText("");
  const [command, filter] = useState("");
  const [tab, choose] = useState<"details" | "assistant">("details");
  const [visit, enterHelp] = useState(0);
  const { run, error, busy } = useAction();
  const { account } = q;
  const copy = useMessageCopy(item, newer || item.history.isError || q.failed || item.work.isError);
  const { history, details: d } = item;
  const failed = history.isError || q.failed || item.work.isError;
  const help = useAssistance(item, composer, newer || failed, locale);
  const { open: openForm, prepared: suggestion } = help;
  const loadingDraft = useDelayed(item.work.isPending);
  const retry = async () => refreshCurrentCase(item, await refresh());
  const { mode, draft } = composer;
  const writing = useWriting(draft, composer.write, mode === "note");
  const review = useReview(
    q.api,
    JSON.stringify([target.externalId, target.version, account.revision, mode, failed, newer]),
  );
  const entry = useRef<HTMLTextAreaElement>(null);
  const [expanded, expand] = useState(false);
  const timeline = useRef<HTMLElement>(null);
  const jumpToEnd = () => {
    const node = timeline.current;
    if (node) node.scrollTop = node.scrollHeight;
  };
  const after = successor(q.rows, target);
  const justReplied =
    q.replied?.externalId === target.externalId &&
    target.version > q.replied.version &&
    d?.state === "open" &&
    !d.waiting;
  const { permitted } = item;
  const canTriage = !failed && !!d && d.kind === "conversation" && account.canWrite && permitted("triage") && !newer;
  const chooseAudience = (value: Mode) => {
    if (!permitted(value) && value !== "reply") return;
    review.cancel();
    composer.switchTo(value);
    entry.current?.focus();
  };
  const showDetails = useCallback(() => {
    if (!details) void run(() => q.changeLayout({ details: true }));
    jump("details");
  }, [details, jump, q, run]);
  // Keep timeline props stable while the composer and the queue change.
  const revealDetails = useRef(showDetails);
  useLayoutEffect(() => {
    revealDetails.current = showDetails;
  }, [showDetails]);
  const translatePart = useCallback(
    (body: string) => {
      openForm("translate", body);
      choose("assistant");
      enterHelp((v) => v + 1);
      revealDetails.current();
    },
    [openForm],
  );
  const assistant = () => {
    if (!help.allowed) return;
    choose("assistant");
    enterHelp((v) => v + 1);
    showDetails();
  };
  const applyReply = () => {
    if (!help.applyReply()) return;
    review.cancel();
    jump("case");
    requestAnimationFrame(() => entry.current?.focus());
  };
  const suggest = (value: string) => {
    if (value.trim()) setText(value);
  };
  const resolve = (name: Command) => {
    display(undefined);
    filter("");
    switch (name) {
      case "reply":
      case "note":
        chooseAudience(name);
        break;
      case "close":
        if (canTriage) void run(() => review.prepare([target], { kind: "close" }));
        break;
      case "snooze":
        if (canTriage) display("snooze");
        break;
      case "search":
        find();
        break;
      case "macros":
        display("macros");
        break;
      case "draft":
        if (help.active && help.canReply) {
          help.open("draft", "");
          assistant();
        }
        break;
      case "assistant":
        assistant();
        break;
      case "help":
      case "commands":
        display("help");
        break;
    }
  };
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.altKey ||
        dialog ||
        text ||
        review.batch ||
        review.busy ||
        document.querySelector('.ac-dialog__scrim, [aria-modal="true"], [role=menu], [role=listbox]')
      )
        return;
      const shortcut = e.metaKey || e.ctrlKey;
      if (e.target === entry.current && shortcut && e.key === "Enter" && !e.shiftKey && mode !== "chat") {
        e.preventDefault();
        e.stopPropagation();
        if (canSend && draft.text.trim()) void run(play);
        return;
      }
      if (
        e.target instanceof HTMLElement &&
        !(shortcut && e.target === entry.current) &&
        (e.target.closest("input, textarea, select, [role=textbox], [role=combobox]") || e.target.isContentEditable)
      )
        return;
      const action = commandFor(e, q.layout.shortcuts);
      if (!action || action === "previousConversation" || action === "nextConversation") return;
      e.preventDefault();
      e.stopPropagation();
      resolve(action);
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  });
  const play = async () => {
    if (mode === "chat") {
      await composer.sendChat();
      requestAnimationFrame(jumpToEnd);
      return;
    }
    const action = await composer.review();
    if (action) await review.prepare([target], action);
  };
  const favorite = item.latest?.own.some((v) => v.kind === "favorite") ?? false;
  const listed = q.rows.find((row) => row.externalId === target.externalId);
  const customer = listed?.customer || item.parts.find((p) => !p.redacted && isCustomer(p))?.author;
  const friendlyName = account.admins.find((a) => a.id === d?.admin)?.name ?? l("unassigned");
  const unresolved = mode !== "chat" && unresolvedFields(draft.text);
  const canSend =
    !unresolved &&
    !!d &&
    !failed &&
    !newer &&
    !!permitted(mode) &&
    (mode === "chat" || account.canWrite) &&
    !busy &&
    composer.enabled &&
    !review.busy &&
    !draft.conflict &&
    !(mode === "reply" && d.ticket && d.ticket.category !== "Customer");
  if (!d && history.isPending && !item.blocked)
    return <LoadingRoom details={details} back={() => open()} row={newer ? undefined : listed} />;
  if (!d)
    return (
      <section className="sd-room sd-empty">
        <Stack>
          <Alert value={message(history.error ?? item.work.error ?? q.query.error)} />
          <Button onClick={() => void retry()}>{l("refreshCase")}</Button>
        </Stack>
        <Button variant="ghost" onClick={() => open()}>
          {l("back")}
        </Button>
      </section>
    );
  const deadline = nextDeadline(d);
  return (
    <>
      <section className="sd-room" aria-label={l("conversation")}>
        <header className="sd-tools sd-room-head">
          <div className="sd-room-title">
            <RoomIdentity data={d} customer={customer} back={() => open()} />
            <MoreMenu label={l("actions")}>
              <MenuItem icon="sliders" onSelect={() => display("actions")}>
                {l("actions")}
              </MenuItem>
              {hasRight(account.policy, "escalateCase") && account.policy?.grants.includes("share") && (
                <MenuItem icon="link" onSelect={() => display("links")}>
                  {l("escalate")}
                </MenuItem>
              )}
              <MenuItem icon="book" onSelect={() => display("articles")}>
                {l("articles")}
              </MenuItem>
              <MenuSeparator />
              <MenuCheckboxItem
                checked={q.layout.events !== false}
                disabled={busy}
                onCheckedChange={(events) => void run(() => q.changeLayout({ events }))}
              >
                {l("showEvents")}
              </MenuCheckboxItem>
              <MenuCheckboxItem
                checked={!!q.layout.collapseBots}
                disabled={busy}
                onCheckedChange={(collapseBots) => void run(() => q.changeLayout({ collapseBots }))}
              >
                {l("collapseBots")}
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuItem icon="keyboard" onSelect={() => display("help")}>
                {l("help")}
              </MenuItem>
            </MoreMenu>
            {canTriage && d.state === "open" && (
              <Button
                size="sm"
                icon="clock"
                iconOnly
                title={l("snooze")}
                aria-label={l("snooze")}
                variant="ghost"
                onClick={() => display("snooze")}
              />
            )}
            {canTriage && (
              <Button
                size="sm"
                variant="default"
                icon={d.state === "closed" ? "unarchive" : "check"}
                aria-label={l(d.state === "closed" ? "reopen" : "close")}
                title={l(d.state === "closed" ? "reopen" : "close")}
                onClick={() =>
                  void run(() => review.prepare([target], { kind: d.state === "closed" ? "open" : "close" }))
                }
              >
                <span className="sd-resolve-label">{l(d.state === "closed" ? "reopen" : "resolve")}</span>
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="sidebar"
              className="sd-open-details"
              title={l("details")}
              aria-label={l("details")}
              onClick={() => {
                choose("details");
                showDetails();
              }}
            />
          </div>
          <div className="sd-case-facts">
            <span className="sd-state" data-open={d.state === "open"}>
              <span className="sd-dot" />
              {show(d.state)}
            </span>
            <span className="sd-assignee">
              <Icon name="person" size={14} />
              <span className="sd-clamp">{friendlyName}</span>
            </span>
            <span className="sd-clamp sd-team">
              {account.teams.find((t) => "team:" + t.id === d.team)?.name ?? (d.team === "unassigned" ? "" : d.team)}
            </span>
            {deadline && (
              <span className="sd-clamp sd-warning sd-due" title={l(deadline.label) + " · " + time(deadline.value)}>
                {deadline.at <= now ? l("overdue") : l(deadline.label)} · {shortTime(deadline.at / 1000)}
              </span>
            )}
            <span className="sd-tools-right">
              {" "}
              <Button
                size="sm"
                icon="star"
                iconOnly
                title={l("favorite")}
                aria-label={l("favorite")}
                variant={favorite ? "well" : "ghost"}
                aria-pressed={favorite}
                disabled={!item.latest}
                onClick={() =>
                  void run(async () => {
                    await item.record({ kind: "favorite", active: !favorite });
                    await item.work.refetch();
                    await q.query.refetch();
                  })
                }
              />
              {help.allowed && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="sparkle"
                  iconOnly
                  className="sd-open-assistant"
                  title={l("aiOpen")}
                  aria-label={l("aiOpen")}
                  onClick={assistant}
                />
              )}
              <Button
                size="sm"
                variant="ghost"
                icon="keyboard"
                iconOnly
                title={l("commands")}
                aria-label={l("commands")}
                onClick={() => display("help")}
              />
            </span>
          </div>
        </header>
        {(newer || failed) && (
          <div className="sd-bar sd-stale">
            <span className="sd-warning">{l(newer ? "newer" : "stale")}</span>
            <Button size="sm" onClick={() => void retry()}>
              {l("refreshCase")}
            </Button>
          </div>
        )}
        <History
          key={mode === "chat" ? "chat" : "history"}
          timeline={timeline}
          chat={mode === "chat"}
          busy={mode === "chat" ? item.work.isFetching : history.isFetching}
        >
          {mode !== "chat" && d.ticket && (
            <div className="sd-card">
              <strong>
                {d.ticket.category} · {d.ticket.number}
              </strong>
              <span>
                {d.ticket.type} · {d.ticket.state}
              </span>
            </div>
          )}
          {mode === "chat" ? (
            <Discussion item={item} composer={composer} />
          ) : (
            <>
              <Transcript
                parts={item.parts}
                source={item.activitySource}
                events={q.layout.events}
                collapseBots={q.layout.collapseBots}
                term={q.filters.query}
                copy={copy.pick}
                translate={help.active ? translatePart : undefined}
              />
              {history.hasNextPage && (
                <More loading={history.isFetchingNextPage} load={() => history.fetchNextPage()} />
              )}
              {!item.parts.length && <p>{l("empty")}</p>}
            </>
          )}
        </History>
        <div data-audience={mode} className="sd-composer">
          <div className="sd-modes">
            {modes
              .filter((m) => m === "reply" || permitted(m))
              .map((m) => (
                <Button
                  size="sm"
                  className="sd-mode"
                  wrap
                  variant={mode === m ? "well" : "ghost"}
                  aria-pressed={mode === m}
                  key={m}
                  disabled={m !== "reply" && !permitted(m)}
                  onClick={() => chooseAudience(m)}
                >
                  {m === "reply" && !permitted(m) ? l("conversation") : l(m)}
                </Button>
              ))}
            {permitted(mode) && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon={expanded ? "shrink" : "expand"}
                title={l(expanded ? "collapse" : "expand")}
                aria-label={l(expanded ? "collapse" : "expand")}
                onClick={() => expand(!expanded)}
              />
            )}
          </div>
          <div className="sd-audience">
            <Icon size={14} name={mode === "reply" ? "reply" : mode === "note" ? "note" : "lock"} />
            {l(
              mode === "reply" && !permitted("reply")
                ? "conversation"
                : mode === "reply"
                  ? "replyInfo"
                  : mode === "note"
                    ? "noteInfo"
                    : "chatInfo",
            )}
            {mode !== "chat" && permitted(mode) && account.sender && " · " + account.sender}
            {mode !== "chat" && (!account.canWrite || !permitted(mode)) && " · " + l("readOnly")}
          </div>
          {help.undo ? (
            <div className="sd-bar sd-ai-added" role="status">
              <small className="sd-ai-hint">
                <Icon name="check" size={16} />
                <span>{l("aiInEditor")}</span>
              </small>
              <Button size="sm" icon="undo" variant="link" onClick={help.undo}>
                {l("aiUndo")}
              </Button>
            </div>
          ) : (
            suggestion &&
            mode === "reply" && (
              <Bar>
                <Button
                  size="sm"
                  variant="well"
                  icon="agent"
                  onClick={() => {
                    help.preview();
                    assistant();
                  }}
                >
                  {l("draftReady")}
                </Button>
                <small>
                  {suggestion.name} · {time(suggestion.at)}
                </small>
              </Bar>
            )
          )}
          <Presence item={item} />
          {draft.conflict && (
            <Stack>
              <span className="sd-warning">{l("conflict")}</span>
              <Bar>
                <Button onClick={() => composer.resolve(false)}>{l("remote")}</Button>
                <Button onClick={() => composer.resolve(true)}>{l("keep")}</Button>
              </Bar>
            </Stack>
          )}
          {draft.failed && (
            <Bar>
              <span className="sd-warning">{l("unsaved")}</span>
              <Button onClick={() => void composer.save()}>{l("retry")}</Button>
            </Bar>
          )}
          {permitted(mode) && (
            <>
              {unresolved && <span className="sd-warning">{l("unresolvedFields")}</span>}
              <Textarea
                ref={entry}
                aria-label={l(mode)}
                placeholder={l("compose")}
                value={draft.text}
                maxLength={25000}
                disabled={!composer.enabled || !permitted(mode)}
                rows={expanded ? 8 : 2}
                onSelect={({ currentTarget: n }) => writing.select({ start: n.selectionStart, end: n.selectionEnd })}
                onChange={(e) => composer.edit(e.target.value)}
                onFocus={() => composer.presence(mode)}
                onBlur={() => composer.presence("view")}
              />
              {mode !== "chat" && composer.enabled && <Formatting w={writing} value={draft} />}
              {mode === "chat" && <TeamMentions item={item} composer={composer} />}
              <div className="sd-bar sd-send">
                <div className="sd-send-tools">
                  {mode !== "chat" && <FormatToggle w={writing} disabled={!composer.enabled} />}
                  {mode !== "chat" && <Attachments composer={composer} />}
                  {mode !== "chat" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="bolt"
                      title={l("macros")}
                      aria-label={l("macros")}
                      onClick={() => display("macros")}
                    />
                  )}
                  {mode !== "reply" && permitted("reply") && (
                    <Button size="sm" variant="ghost" hidden={!draft.text.trim()} onClick={() => suggest(draft.text)}>
                      {l("copyReply")}
                    </Button>
                  )}
                  {mode === "reply" && help.allowed && help.canReply && (
                    <Button className="sd-ai-write" size="sm" variant="well" icon="sparkle" wrap onClick={assistant}>
                      {l("aiCompose")}
                    </Button>
                  )}
                  {/* Keep the tools mounted when typing starts and autosave finishes. */}
                  <small hidden={!loadingDraft && (!draft.dirty || draft.failed)}>
                    {l(loadingDraft ? "loading" : "saving")}
                  </small>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  icon={mode === "chat" ? "send" : "arrowRight"}
                  className="sd-submit"
                  aria-label={mode === "chat" ? l("sendChat") : `${l("review")} · ${l(mode)}`}
                  title={mode === "chat" ? l("sendChat") : l("review") + " · Ctrl + Enter"}
                  loading={busy || composer.busy}
                  disabled={!canSend || !draft.text.trim()}
                  onClick={() => void run(play)}
                >
                  {mode === "chat" ? (
                    l("sendChat")
                  ) : (
                    <span>
                      {l("review")}
                      <span className="sd-review-mode"> · {l(mode)}</span>
                    </span>
                  )}
                </Button>
              </div>
            </>
          )}
          {justReplied && canTriage && (
            <Bar>
              <small title={l("noDeliveryClaim")}>{l("replyRecorded")}</small>
              <Button variant="ghost" size="sm" onClick={() => resolve("close")}>
                {l("resolve")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => resolve("snooze")}>
                {l("snooze")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => q.setReplied(undefined)}>
                {l("dismiss")}
              </Button>
            </Bar>
          )}
          <Alert value={error || (item.work.isError ? message(item.work.error) : "")} />
        </div>
      </section>
      {(details || focus === "details") && (
        <Inspector>
          {resize}
          <div className="sd-tabs">
            <Button
              size="sm"
              variant={tab === "details" ? "well" : "ghost"}
              aria-pressed={tab === "details"}
              onClick={() => choose("details")}
            >
              {l("details")}
            </Button>
            {help.allowed && (
              <Button
                size="sm"
                variant={tab === "assistant" ? "well" : "ghost"}
                icon="sparkle"
                aria-pressed={tab === "assistant"}
                aria-label={l("aiHelp")}
                title={l("aiHelp")}
                onClick={() => choose("assistant")}
              >
                <span className="sd-assistant-label">{l("aiHelp")}</span>
                <span className="sd-assistant-short">{l("aiShort")}</span>
              </Button>
            )}
            <span className="sd-open-external">
              <External url={d.url}>
                <Icon name="external" size={16} />
                <span className="ac-visually-hidden">{l("openExternal")}</span>
              </External>
            </span>
            <CloseButton
              label={l("back")}
              onClick={(event) => {
                const room = event.currentTarget.closest(".sd-desk")?.querySelector(".sd-room");
                jump("case");
                if (details && room?.getClientRects().length) void run(() => q.changeLayout({ details: false }));
              }}
            />
          </div>
          <div className="sd-side-scroll">
            {tab === "assistant" && help.allowed ? (
              <Assistant key={visit} help={help} apply={applyReply} refresh={() => void run(retry)} />
            ) : (
              <CaseDetails
                refreshCase={retry}
                item={item}
                details={d}
                review={!failed && !newer ? review : undefined}
                triage={canTriage ? review : undefined}
                open={open}
                escalate={() => display("links")}
                articles={() => display("articles")}
              />
            )}
          </div>
        </Inspector>
      )}
      {dialog === "help" && (
        <Modal small title={l("help")} close={() => display(undefined)}>
          <Line label={l("commands")} value={command} change={filter} type="search" />
          {shortcuts
            .filter(([k]) => (k !== "assistant" || help.allowed) && (k !== "draft" || (help.active && help.canReply)))
            .filter(([k]) => l(k).toLowerCase().includes(command.trim().toLowerCase()))
            .map((entry) => {
              const [k] = entry;
              const key = binding(entry, q.layout.shortcuts);
              return (
                <Button variant="ghost" key={k} onClick={() => resolve(k)}>
                  {l(k)}
                  {key && <kbd>{key}</kbd>}
                </Button>
              );
            })}
        </Modal>
      )}
      {(dialog === "actions" || dialog === "snooze") && (
        <ActionDialog
          item={item}
          data={d}
          close={() => display(undefined)}
          review={review}
          snooze={dialog === "snooze"}
          link={() => display("links")}
          article={() => display("articles")}
          disabled={newer || failed}
        />
      )}
      {(dialog === "macros" || dialog === "articles") && (
        <Library
          item={item}
          source={dialog}
          close={() => display(undefined)}
          insert={(value) => {
            composer.edit(draft.text ? draft.text + "\n" + value : value);
            display(undefined);
          }}
        />
      )}
      {dialog === "links" && <LinkDialog item={item} close={() => display(undefined)} />}
      {text && (
        <Modal
          title={l("copyReply")}
          close={stopPreview}
          actions={
            <Button
              disabled={!permitted("reply") || newer || failed}
              variant="primary"
              onClick={() => {
                composer.copyToReply(text);
                stopPreview();
                jump("case");
              }}
            >
              {l("replaceReply")}
            </Button>
          }
        >
          <strong>
            {l("replyInfo")} · {d.title}
          </strong>
          <div className="sd-copy">{text}</div>
        </Modal>
      )}
      {copy.text && <EmailFromText queue={q} text={copy.text} close={copy.close} />}
      <OperationReview
        control={review}
        allowNext={!!after}
        finished={(outcomes, choices, advance) => {
          for (const r of choices)
            if (
              (r.action.kind === "note" || r.action.kind === "reply") &&
              typeof r.action.body === "string" &&
              outcomes.some((o) => o.receipt?.id === r.id && o.state === "done")
            )
              shelf.delivered(target, r.action.kind, r.action.body, r.action.marks);
          if (outcomes.length === 1 && outcomes[0]?.state === "done") {
            item.afterChange(choices[0]?.action.kind);
            toast.show(l(choices[0]?.action.kind === "reply" ? "replyRecorded" : "done"));
            q.setReplied(choices[0]?.action.kind === "reply" ? target : undefined);
            if (advance && after) {
              open(after);
              void q.query.refetch();
            } else void refresh();
          } else void q.query.refetch();
        }}
      />
    </>
  );
}
function Activity({ part, changes }: { part: Part; changes?: ReturnType<typeof useLinkedActivity> }) {
  const { l, time } = useLabels();
  const [open, expand] = useState(false);
  const { label, summary, facts } = describeActivity(l, time, part, changes?.(part));
  const line = (
    <span className="sd-activity">
      {part.author && <strong dir="auto">{part.author}</strong>}
      <span dir="auto">{label}</span>
      {summary && (
        <span className="sd-change-brief" dir="auto">
          {summary}
        </span>
      )}
      <time title={localZone + " · " + part.id}>{time(part.at)}</time>
    </span>
  );
  if (!facts.length) return line;
  return (
    <Disclosure className="sd-change" summary={line} onOpenChange={expand}>
      {open && (
        <dl className="sd-change-values">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd dir="auto">{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </Disclosure>
  );
}
type EventBlock = { events: Part[]; source?: ActivitySource };
function ActivityRows({ events, source }: EventBlock) {
  if (needsLinkedActivity(events, source)) return <LinkedRows events={events} source={source} />;
  return events.map((part) => <Activity key={part.id} part={part} />);
}
function LinkedRows({ events, source }: Required<EventBlock>) {
  const changes = useLinkedActivity(source);
  return events.map((part) => <Activity key={part.id} part={part} changes={changes} />);
}
function ActivityGroup({ events, source }: EventBlock) {
  const { l, time } = useLabels();
  const [expanded, expand] = useState(false);
  const first = events[0];
  if (!first) return null;
  if (events.length === 1) return <ActivityRows events={events} source={source} />;
  return (
    <Disclosure
      className="sd-activity-group"
      summary={
        <span className="sd-activity-label" title={time(first.at)}>
          {l("providerActivity")} · {events.length}
        </span>
      }
      onOpenChange={expand}
    >
      {expanded && (
        <div className="sd-activity-list">
          <ActivityRows events={events} source={source} />
        </div>
      )}
    </Disclosure>
  );
}
const Transcript = memo(function Transcript({
  parts,
  source,
  events,
  collapseBots,
  term,
  translate,
  copy,
}: {
  parts: Part[];
  source?: ActivitySource;
  events?: boolean;
  collapseBots?: boolean;
  term?: string;
  translate?: (body: string) => void;
  copy?: (p: Part) => void;
}) {
  const { l, time } = useLabels();
  const rows = useMemo(() => timelineRows(parts, events), [parts, events]);
  return rows.map((row) => {
    if (row.events) return <ActivityGroup key={"activity:" + row.events[0]?.id} events={row.events} source={source} />;
    const p = row.part;
    const message = (
      <div key={p.id} className="sd-message-row">
        <Message part={p} term={term} translate={translate} copy={copy} />
      </div>
    );
    return collapseBots && !p.redacted && isBot(p) && messageKind(p) === "staff" ? (
      <Disclosure key={p.id} summary={[p.author, l("botMessage"), time(p.at)].filter(Boolean).join(" · ")}>
        {message}
      </Disclosure>
    ) : (
      message
    );
  });
});

const Message = memo(function Message({
  part: p,
  translate,
  copy,
  term,
}: {
  term?: string;
  part: Part;
  translate?: (body: string) => void;
  copy?: (p: Part) => void;
}) {
  const { l, time, show } = useLabels();
  const [load, see] = useState<string>();
  const timestamp = time(p.at);
  const kind = messageKind(p);
  const author = sender(l, p);
  const automatic = !p.redacted && kind === "staff" && isBot(p);
  return (
    <article className="sd-message" data-kind={kind}>
      <div className="sd-message-author">
        {!p.redacted && p.author && <Avatar aria-hidden="true" name={p.author} size="sm" />}
        <strong>{author}</strong>
        {kind === "note" ? (
          <span className="sd-note-label">
            <Icon name="lock" size={14} />
            {l("note")}
          </span>
        ) : automatic ? (
          <span className="sd-automation">
            <Icon name="agent" size={14} />
            {l("botReply")}
          </span>
        ) : (
          !p.redacted &&
          !["comment", "sent", "message", "source", "reply"].includes(p.type) && <span>{show(p.type)}</span>
        )}
        {p.delivery && <small>{show(p.delivery)}</small>}
        <time title={timestamp + " · " + localZone + " · " + p.id}>{timestamp}</time>
      </div>
      {!p.redacted && (
        <>
          <div className="sd-copy">
            <Highlight text={p.body} term={term} />
          </div>
          {!!p.tags?.length && (
            <small className="sd-copy">
              {l("tagPart")} · {p.tags.map((t) => t.name).join(" · ")}
            </small>
          )}
          {p.attachments.map((a) => (
            <div key={a.url} className="sd-attachment">
              <External url={a.url}>{a.name}</External>
              {/^image\/(png|jpeg|gif|webp)$/.test(a.mime) && (
                <Button size="sm" variant="link" onClick={() => see(load === a.url ? undefined : a.url)}>
                  {l("preview")}
                </Button>
              )}
              {load === a.url && <img loading="lazy" alt={a.name} src={a.url} referrerPolicy="no-referrer" />}
            </div>
          ))}
          {Object.entries(p.translations).map(([key, value]) => (
            <p className="sd-copy" key={key}>
              {key} · {value}
            </p>
          ))}
          {((translate && p.body) || (copy && publicText(p))) && (
            <div className="sd-translate">
              {translate && p.body && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="globe"
                  title={l("translate")}
                  aria-label={l("translate")}
                  onClick={() => translate(p.body)}
                />
              )}
              {copy && publicText(p) && (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  icon="mail"
                  aria-label={l("copyAsEmail")}
                  title={l("copyAsEmail")}
                  onClick={() => copy(p)}
                />
              )}
            </div>
          )}
        </>
      )}
    </article>
  );
});
function Presence({ item }: { item: OpenCase }) {
  const { l, show } = useLabels();
  const others = item.latest?.own.filter((v) => v.kind === "presence" && v.actor !== item.queue.userId) ?? [];
  const team = useTeam(item.queue.orgId);
  return others.length ? (
    <small>
      {l("presence")} ·{" "}
      {others
        .map((v) => [team.data?.people.find((p) => p.id === v.actor)?.name, show(v.data.mode ?? "view")].join(" "))
        .join(", ")}
    </small>
  ) : null;
}
function Discussion({ item, composer }: { item: OpenCase; composer: Composer }) {
  const { l, time } = useLabels();
  const people = useTeam(item.queue.orgId).data?.people;
  const {
    chat,
    record,
    work: { refetch },
  } = item;
  const own = item.latest?.own;
  const { replyTo } = composer;
  const messages = useMemo(() => {
    const pins = new Set(own?.filter((v) => v.kind === "pin").map((v) => v.key));
    const names = new Map(people?.map((p) => [p.id, p.name]));
    const bodies = new Map(chat.map((m) => [m.id, m.text.text]));
    return chat.map((m) => {
      const pinned = pins.has(m.id);
      return (
        <article className="sd-message" data-kind="chat" key={m.id}>
          <small>
            {names.get(m.actor) ?? l("operator")} · {time(m.at)}
          </small>
          {m.text.parent && <blockquote>{bodies.get(m.text.parent)}</blockquote>}
          <div className="sd-copy">{m.text.text}</div>
          <Bar>
            <Button size="sm" variant="link" onClick={() => replyTo(m.id)}>
              {l("reply")}
            </Button>
            <Button
              size="sm"
              variant="link"
              aria-pressed={pinned}
              onClick={() =>
                void record({ kind: "pin", id: m.id, active: !pinned })
                  .then(() => refetch())
                  .catch(() => {})
              }
            >
              {l("favorite")}
            </Button>
          </Bar>
        </article>
      );
    });
  }, [chat, own, people, l, time, replyTo, record, refetch]);
  return (
    <Stack>
      <strong>{l("chatInfo")}</strong>
      {item.work.hasNextPage && (
        <More loading={item.work.isFetchingNextPage} load={() => item.work.fetchNextPage()} older />
      )}
      {messages}
    </Stack>
  );
}
function TeamMentions({ item, composer: c }: { item: OpenCase; composer: Composer }) {
  const { l } = useLabels();
  const people = useTeam(item.queue.orgId).data?.people ?? [];
  const [open, toggle] = useState(false);
  return (
    <Stack>
      <Bar>
        <Button variant="link" size="sm" onClick={() => toggle(!open)}>
          {l("mentions")} · {c.mentions.length}
        </Button>
        {c.parent && (
          <Button variant="link" size="sm" onClick={() => c.replyTo(undefined)}>
            {l("cancel") + " · " + l("reply")}
          </Button>
        )}
      </Bar>
      {open && (
        <Options
          label={l("members")}
          value={c.mentions}
          items={people.filter((p) => p.id !== item.queue.userId).map((p) => ({ value: p.id, label: p.name }))}
          change={c.mention}
        />
      )}
    </Stack>
  );
}
function Attachments({ composer: c }: { composer: Composer }) {
  const { l } = useLabels();
  const [show, toggle] = useState(false);
  const [failed, fail] = useState(false);
  const { draft } = c;
  const add = async (files: File[]) => {
    fail(false);
    if (
      files.length + draft.attachments.length > 6 ||
      files.reduce((n, f) => n + f.size, 0) + draft.attachments.reduce((n, f) => n + f.data.length * 0.75, 0) >
        4 * 1024 * 1024
    ) {
      fail(true);
      return;
    }
    try {
      const added = await Promise.all(
        files.map(
          (f) =>
            new Promise<FileToSend>((resolve, reject) => {
              const r = new FileReader();
              r.onerror = reject;
              r.onload = () => resolve({ name: f.name, type: f.type, data: String(r.result).split(",")[1] ?? "" });
              r.readAsDataURL(f);
            }),
        ),
      );
      c.files([...draft.attachments, ...added]);
    } catch {
      fail(true);
    }
  };
  return (
    <>
      <Bar>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="attach"
          title={l("attach")}
          aria-label={l("attach")}
          aria-expanded={show}
          onClick={() => toggle(!show)}
        />
        {identified(draft.attachments).map(({ file: f, key }) => (
          <Button
            key={key}
            size="sm"
            variant="ghost"
            onClick={() => c.files(draft.attachments.filter((file) => file !== f))}
          >
            {l("remove")} · {f.name}
          </Button>
        ))}
      </Bar>
      {show && (
        <Stack>
          <Field label={l("files")}>
            <Input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,text/plain,text/csv,application/pdf,application/zip"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                void add(files);
              }}
            />
          </Field>
          <small>{l("filesHint")}</small>
          {c.mode === "reply" && (
            <Line
              label={l("quick")}
              value={draft.options.join("\n")}
              change={(v) => c.quick(v ? v.split("\n").slice(0, 5) : [])}
              lines={3}
              limit={404}
            />
          )}
        </Stack>
      )}
      {failed && <Alert value={l("filesHint")} />}
    </>
  );
}
