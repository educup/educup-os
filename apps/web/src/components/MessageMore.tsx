import {
  type Message,
  mayDeleteMessage,
  mayReviseMessage,
  useDeleteMessage,
  useKeptMessage,
  usePinMessage,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { canForward } from "@agenteschat/client/lib/forward";
import { messagePath } from "@agenteschat/client/lib/message-links";
import { can } from "@agenteschat/client/lib/permissions";
import { threadStarted } from "@agenteschat/client/lib/threads";
import { listedText } from "@agenteschat/client/lib/voice";
import { Button, Dialog, DialogFooter, MessageBarTime, MoreMenu } from "@agenteschat/ui";
import { chartBlocksOf, chartBlockToWidgetSpec } from "@agenteschat/ui/widgets/spec";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useChannelActions } from "@/components/channel-actions";
import { MenuEntries } from "@/components/DesktopMenus";
import { ResolveButton } from "@/components/live/media/ResolveBits";
import { useOrg } from "@/components/org-context";
import { useChannelThread } from "@/components/threads/ThreadLines";
import { PinToDashboard } from "@/components/widgets/PinToDashboard";
import {
  contextMenuHandler,
  copyText,
  type MenuEntry,
  QUICK_REACTIONS,
  selectedTextAt,
  tidy,
} from "@/lib/context-menu";
import { publicOrigin } from "@/lib/public-origin";
import { useToast } from "@/lib/toast";
import { ForwardDialog } from "./ForwardDialog";
import { CorrectionDialog } from "./MessageFeedback";
import { MessageHistoryDialog, useReopensEdit } from "./MessageHistory";
import { SafetyDialog } from "./Moderation";
import { selectionSource } from "./QuoteSelection";
import { DOWN, type MessageReactionState, ReactButton, ReactionPicker, reactionOf } from "./Reactions";
import { RemindMeDialog, useKeepActions } from "./RemindMe";
import { useReplyPrivately } from "./reply-elsewhere";
import { SaveToWikiDialog } from "./SaveToWiki";
import { useFollowToggle } from "./threads/ThreadBits";

/** A message's address (`messagePath`): its conversation, or a reply's thread, with `?m=` (it scrolls to it). */
export const messageLink = (
  origin: string,
  orgId: string,
  m: Pick<Message, "id" | "channelId"> & { threadId?: string | null },
) => `${origin}${messagePath(orgId, m)}`;

/** "…" on any message: the same list as its right click (`useMessageMenu`'s `more`). */
export function MessageMoreMenu({ entries }: { entries: BuildEntries }) {
  const { t } = useTranslation();
  if (!entries) return null;
  return (
    <MoreMenu label={t("channel.more")}>
      <BuiltEntries entries={entries} />
    </MoreMenu>
  );
}

/** A message's entries, built as their menu opens (null: it has none). */
export type BuildEntries = (() => MenuEntry[]) | null;

/** The entries themselves, inside an open menu. */
export function BuiltEntries({ entries }: { entries: NonNullable<BuildEntries> }) {
  return <MenuEntries entries={entries()} />;
}

/**
 * The second way to answer a message, in its thread: "Responder em thread", or "Abrir thread" once it holds something.
 * Null in a thread view, and where nothing can be written under a message with no thread to read.
 */
function useThreadReply(message: Message) {
  const { t } = useTranslation();
  const actions = useChannelActions();
  const started = useChannelThread((view) => {
    const thread = view?.byId.get(message.threadId ?? message.id);
    return thread !== undefined && threadStarted(thread);
  });
  if (!actions?.replyInThread || message.local || !(actions.reply || started)) return null;
  return {
    label: t(started ? "threads.open" : "channel.replyInThread"),
    run: () => actions.replyInThread?.(message),
  };
}

/** The hover bar's two answers: "Responder" (here, quoting it) and "Responder em thread" (the panel). */
export function ReplyButtons({ message }: { message: Message }) {
  const { t } = useTranslation();
  const actions = useChannelActions();
  const inThread = useThreadReply(message);
  return (
    <>
      {actions?.reply && !message.local && (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="reply"
          aria-label={t("channel.reply")}
          title={t("channel.reply")}
          onClick={() => actions.reply?.(message)}
        />
      )}
      {inThread && (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="thread"
          aria-label={inThread.label}
          title={inThread.label}
          onClick={inThread.run}
        />
      )}
    </>
  );
}

/** People's messages: the same glass bar as agents': Reagir, Responder, Responder em thread and "…". */
export function PersonMessageActions({
  message,
  authorName,
  reactions,
  more,
}: {
  message: Message;
  authorName: string;
  reactions: MessageReactionState;
  more: BuildEntries;
}) {
  const { t } = useTranslation();
  return (
    <div className="ac-msg__actions" role="toolbar" aria-label={t("channel.actions", { name: authorName })}>
      <MessageBarTime />
      <ReactButton reactions={reactions} />
      <ReplyButtons message={message} />
      <ResolveButton message={message} />
      <MessageMoreMenu entries={more} />
    </div>
  );
}

function DeleteMessageDialog({ orgId, messageId, close }: { orgId: string; messageId: string; close: () => void }) {
  const { t, i18n } = useTranslation();
  const remove = useDeleteMessage(orgId);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) close();
      }}
      title={t("channel.deleteMessage")}
      description={t("channel.deleteMessageConfirm")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter note={remove.isError ? errorText(t, remove.error, i18n.language) : undefined}>
        <Button disabled={remove.isPending} onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          loading={remove.isPending}
          onClick={() => remove.mutate(messageId, { onSuccess: close })}
        >
          {t("channel.deleteMessage")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * A message's menu (lib/context-menu.ts), one list for its right click and its "…" (`more`): reactions with every
 * emoji, Responder, Responder em thread, no canal e em particular (ADR 0334), Seguir thread (on a thread's root),
 * Copiar texto, Copiar link, Salvar, Lembrar, Fixar mensagem, Salvar na wiki. With text selected in it, the
 * selection's own menu (Copiar, Citar, Responder; Salvar na wiki saves the selection). `touch` is the same menu for a
 * long press on touch, where it stands in for the bar, so an agent's reply (`feedback`) also has the bar's Não ajudou
 * and Corrigir resposta. `dialog` goes with the message. Fixar needs `post` (the server's rule) and a conversation that
 * isn't read only.
 */
export function useMessageMenu(
  message: Message,
  channelName: string,
  options: {
    reactions: MessageReactionState;
    feedback?: boolean;
    agentName?: string;
    readOnly?: boolean;
    replyInThread?: boolean;
  },
) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const qc = useQueryClient();
  const toast = useToast();
  const actions = useChannelActions();
  const inThread = useThreadReply(message);
  const replyPrivately = useReplyPrivately(message);
  const { reactions } = options;
  // What Salvar na wiki saves: the selection when it was asked, else the whole message.
  const [saving, setSaving] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [revision, setRevision] = useState<{ message: Message; editing: boolean } | null>(null);
  const reopen = useReopensEdit((message) => setRevision({ message, editing: true }));
  const editMessage =
    !options.readOnly && actions?.edit && can(org, "post") && mayReviseMessage(message, me.user.id)
      ? () => setRevision({ message, editing: true })
      : undefined;
  const [reporting, setReporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletable =
    !options.readOnly &&
    !org.deletion &&
    actions?.canRemove !== false &&
    mayDeleteMessage(qc, org, me.user.id, message);
  const [forwarding, setForwarding] = useState(false);
  const pin = usePinMessage(org.id);
  // Mine alone (ADR 0332): offered on anyone's message, also where I can only read.
  const kept = useKeptMessage(org.id, message.id);
  const keep = useKeepActions();
  const [reminding, setReminding] = useState(false);
  // A thread's root in the channel: whether I follow its thread (undefined: no thread under it).
  const following = useChannelThread((view) => view?.byId.get(message.id)?.following);
  const setFollowing = useFollowToggle();
  // An agent's chart can go on a board as a widget (ADR 0135): the first one the message has that reads as one.
  // Fast guard: skip markdown fence scanning on the ~99% of messages that contain no fenced code block.
  const chart = useMemo(
    () =>
      message.author.type === "agent" &&
      message.author.id &&
      !message.local &&
      !options.readOnly &&
      message.body.includes("```")
        ? (chartBlocksOf(message.body).find((b) => chartBlockToWidgetSpec(b) !== null) ?? null)
        : null,
    [message.author.type, message.author.id, message.local, message.body, options.readOnly],
  );
  const [pinningChart, setPinningChart] = useState(false);
  const entries = (selected: string, touch = false): MenuEntry[] => {
    if (message.local || message.deletedAt) return [];
    const copy = (text: string, id: string, label: string): MenuEntry => ({
      kind: "item",
      id,
      label,
      icon: "copy",
      run: () => void copyText(text, () => toast.show(t("contextMenu.textCopied"))),
    });
    const inChannel = actions?.replyInChannel?.(message);
    const privately = replyPrivately();
    const reply: MenuEntry[] = [
      ...(actions?.reply
        ? [
            {
              kind: "item" as const,
              id: "reply",
              label: t("contextMenu.reply"),
              icon: "reply" as const,
              run: () => actions.reply?.(message),
            },
          ]
        : []),
      ...(inThread
        ? [
            {
              kind: "item" as const,
              id: "reply-in-thread",
              label: inThread.label,
              icon: "thread" as const,
              run: inThread.run,
            },
          ]
        : []),
      ...(inChannel
        ? [
            {
              kind: "item" as const,
              id: "reply-in-channel",
              label: t("channel.replyToChannel"),
              icon: "comment" as const,
              run: inChannel,
            },
          ]
        : []),
      ...(privately
        ? [
            {
              kind: "item" as const,
              id: "reply-privately",
              label: t("channel.replyPrivately"),
              icon: "lock" as const,
              run: privately,
            },
          ]
        : []),
    ];
    const forward: MenuEntry[] = canForward(message)
      ? [
          {
            kind: "item",
            id: "forward",
            label: t("forward.action"),
            icon: "forward",
            run: () => setForwarding(true),
          },
        ]
      : [];
    const follow: MenuEntry[] =
      following === undefined
        ? []
        : [
            {
              kind: "item",
              id: "follow",
              label: t(following ? "threads.actions.unfollow" : "threads.actions.follow"),
              icon: "bell",
              run: () => setFollowing(message.id, !following),
            },
          ];
    const copyLink: MenuEntry = {
      kind: "item",
      id: "copy-link",
      label: t("messageRefs.copy"),
      icon: "link",
      run: () =>
        void copyText(messageLink(publicOrigin(), org.id, message), () => toast.show(t("contextMenu.linkCopied"))),
    };
    const wiki = (text: string): MenuEntry => ({
      kind: "item",
      id: "wiki",
      label: t("contextMenu.saveToWiki"),
      icon: "book",
      run: () => setSaving(text),
    });
    if (selected) {
      // "Citar": the selected words into the composer, as a quote (the Q key does the same).
      const source = selectionSource(message.id);
      const quote: MenuEntry[] = actions?.quote
        ? [
            {
              kind: "item",
              id: "quote",
              label: t("contextMenu.quote"),
              icon: "quote",
              run: () => actions.quote?.(selected, source),
            },
          ]
        : [];
      return [
        copy(selected, "copy", t("contextMenu.copy")),
        ...quote,
        ...reply,
        { kind: "separator" },
        copyLink,
        wiki(selected),
      ];
    }
    // A file with no words has no text to copy or save; a voice message only what was typed beside it.
    const text = listedText(message.body, message.meta);
    const words = text.trim() !== "";
    const pinned = Boolean(message.pinned);
    const pinEntry: MenuEntry | null =
      options.readOnly || !can(org, "post")
        ? null
        : {
            kind: "item",
            id: "pin",
            label: t(pinned ? "contextMenu.unpin" : "contextMenu.pin"),
            icon: "pin",
            run: () =>
              pin.mutate(
                { channelId: message.channelId, messageId: message.id, pinned: !pinned },
                { onSuccess: () => toast.show(t(pinned ? "contextMenu.unpinned" : "contextMenu.pinned")) },
              ),
          };
    const mine: MenuEntry[] = [
      {
        kind: "item",
        id: "save",
        label: t(kept?.saved ? "savedMessages.unsave" : "savedMessages.save"),
        icon: "bookmark",
        run: () => keep.save(message.id, !kept?.saved),
      },
      {
        kind: "item",
        id: "remind",
        label: t(kept?.remindAt ? "savedMessages.changeReminder" : "savedMessages.remind"),
        icon: "clock",
        run: () => setReminding(true),
      },
    ];
    return [
      {
        kind: "reactions",
        label: t("contextMenu.react"),
        emojis: QUICK_REACTIONS,
        pick: (emoji) => reactions.toggle(reactionOf(emoji)),
        more: { label: t("reactions.add"), run: () => setPicking(true) },
      },
      ...reply,
      ...follow,
      ...(!message.local && !message.deletedAt
        ? [
            {
              kind: "item" as const,
              id: "info",
              icon: "info" as const,
              label: t("messageHistory.info"),
              run: () => setRevision({ message, editing: false }),
            },
          ]
        : []),
      ...(editMessage && !document.querySelector(".ac-composer[data-voice]")
        ? [
            {
              kind: "item" as const,
              id: "edit",
              icon: "edit" as const,
              label: t("messageHistory.edit"),
              run: actions?.edit && !message.meta?.artifacts ? () => actions.edit?.(message) : editMessage,
            },
          ]
        : []),
      ...forward,
      ...(touch && options.feedback
        ? ([
            {
              kind: "item",
              id: "not-helpful",
              label: t("channel.notHelpful"),
              icon: "thumbDown",
              run: () => reactions.toggle(DOWN),
            },
            { kind: "item", id: "correct", label: t("channel.correct"), icon: "edit", run: () => setCorrecting(true) },
          ] satisfies MenuEntry[])
        : []),
      { kind: "separator" },
      ...(words ? [copy(text, "copy-text", t("contextMenu.copyText"))] : []),
      copyLink,
      { kind: "separator" },
      ...mine,
      { kind: "separator" },
      ...(pinEntry ? [pinEntry] : []),
      ...(chart
        ? ([
            {
              kind: "item",
              id: "pin-widget",
              label: t("widgets.pin.label"),
              icon: "grid",
              run: () => setPinningChart(true),
            },
          ] satisfies MenuEntry[])
        : []),
      ...(words ? [wiki(text)] : []),
      ...(message.author.id !== me.user.id
        ? [
            {
              kind: "item",
              id: "report-message",
              label: t("moderation.reportMessage"),
              icon: "alert",
              run: () => setReporting(true),
            } as const,
          ]
        : []),
      ...(deletable
        ? [
            { kind: "separator" } as const,
            {
              kind: "item",
              id: "delete",
              icon: "trash",
              danger: true,
              label: t("channel.deleteMessage"),
              run: () => setDeleting(true),
            } as const,
          ]
        : []),
    ];
  };
  const onContextMenu = contextMenuHandler((e) => entries(selectedTextAt(e.target)));
  // Each row holds these and few are ever opened: their words are put together then.
  const none = Boolean(message.local || message.deletedAt);
  const more: BuildEntries = none || message.deleted ? null : () => tidy(entries(""));
  const touch: BuildEntries = none ? null : () => tidy(entries("", options.feedback));
  const dialog = (
    <>
      {reporting && (
        <SafetyDialog action={{ kind: "reportMessage", messageId: message.id }} close={() => setReporting(false)} />
      )}
      {reminding && (
        <RemindMeDialog messageId={message.id} remindAt={kept?.remindAt ?? null} close={() => setReminding(false)} />
      )}
      {revision && <MessageHistoryDialog {...revision} close={() => setRevision(null)} reopen={reopen} />}
      {deleting && <DeleteMessageDialog orgId={org.id} messageId={message.id} close={() => setDeleting(false)} />}
      {saving !== null && (
        <SaveToWikiDialog
          open
          onClose={() => setSaving(null)}
          text={saving}
          source={{ kind: "message", channelId: message.channelId, messageId: message.id }}
          from={t("wiki.fromMessage", { channel: channelName })}
        />
      )}
      {forwarding && <ForwardDialog message={message} onClose={() => setForwarding(false)} />}
      {pinningChart && chart && message.author.id && (
        <PinToDashboard
          orgId={org.id}
          messageId={message.id}
          agentId={message.author.id}
          block={chart}
          onClose={() => setPinningChart(false)}
        />
      )}
      {correcting && (
        <CorrectionDialog
          open
          onOpenChange={setCorrecting}
          messageId={message.id}
          agentName={options.agentName ?? ""}
        />
      )}
      {picking && (
        <ReactionPicker
          open
          onOpenChange={setPicking}
          onPick={(emoji) => reactions.toggle(reactionOf(emoji))}
          side="bottom"
          align="end"
          // The whole row's box (`.ac-msg` is positioned): the picker opens beside the row, as its menu did.
          trigger={<span aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none" }} />}
        />
      )}
    </>
  );
  return { onContextMenu, touch, more, dialog, deletable, editMessage };
}
