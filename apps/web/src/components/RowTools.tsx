import type { Message } from "@agenteschat/client";
import { type MouseEvent, type RefObject, useLayoutEffect } from "react";
import { ResolveButton } from "./live/media/ResolveBits";
import { MessageFeedback } from "./MessageFeedback";
import {
  type BuildEntries,
  BuiltEntries,
  MessageMoreMenu,
  PersonMessageActions,
  ReplyButtons,
  useMessageMenu,
} from "./MessageMore";
import { useMessageReactions } from "./Reactions";
import type { RowReach } from "./RowBar";

/** What a row asks of its tools once they are built. */
export interface MessageTools {
  onContextMenu: (e: MouseEvent) => void;
  touch: BuildEntries;
  edit: (() => void) | undefined;
}
export type MessageToolsRef = RefObject<RowReach<MessageTools> | null>;

/**
 * Everything a person can do with a message: its bar, its menus and the dialogs they open. Built when the row is first
 * reached (`RowBar`): each row of a conversation held the reactions' query, two mutations and a dozen states of dialogs
 * for what is done to one message in hundreds.
 */
export function RowTools({
  message,
  bar,
  feedback,
  readOnly,
  reached,
  name,
  agentName,
  channelName,
  tools,
}: {
  message: Message;
  /** An agent's reply (its feedback), a person's message, or only "…" for whoever may delete it. */
  bar: "feedback" | "person" | "delete" | null;
  feedback: boolean;
  readOnly: boolean;
  /** Its newest reactions are read then, on a reply that takes feedback. */
  reached: boolean;
  name: string;
  agentName: string;
  channelName: string;
  tools: RefObject<MessageTools | null>;
}) {
  const reactions = useMessageReactions(message.id, message.reactions, { feedback, load: feedback && reached });
  const menu = useMessageMenu(message, channelName, { reactions, feedback, readOnly, agentName });
  useLayoutEffect(() => {
    tools.current = { onContextMenu: menu.onContextMenu, touch: menu.touch, edit: menu.editMessage };
  });
  useLayoutEffect(
    () => () => {
      tools.current = null;
    },
    [tools],
  );
  return (
    <>
      {bar === "feedback" && (
        <MessageFeedback
          messageId={message.id}
          agentName={agentName}
          reactions={reactions}
          quick={
            <>
              <ReplyButtons message={message} />
              <ResolveButton message={message} />
            </>
          }
          more={<MessageMoreMenu entries={menu.more} />}
        />
      )}
      {bar === "person" && (
        <PersonMessageActions message={message} authorName={name} reactions={reactions} more={menu.more} />
      )}
      {bar === "delete" && (
        <div className="ac-msg__actions">
          <MessageMoreMenu entries={menu.more} />
        </div>
      )}
      {menu.dialog}
    </>
  );
}

/** The menu a long press opens: the finger that holds the row built its tools as it went down. */
export function TouchEntries({ tools }: { tools: MessageToolsRef }) {
  const touch = tools.current?.built()?.touch;
  return touch ? <BuiltEntries entries={touch} /> : null;
}
