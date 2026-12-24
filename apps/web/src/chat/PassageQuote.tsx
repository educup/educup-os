import type { Message } from "@agenteschat/client";
import { filePath } from "@agenteschat/client/lib/message-links";
import { type PassageRef, passageBlocks } from "@agenteschat/client/lib/passage";
import { aimPassage, usePassageGone } from "@agenteschat/client/lib/passage-aim";
import type { QuoteSource } from "@agenteschat/client/lib/quotes";
import { quoteExcerpt } from "@agenteschat/client/lib/reply";
import { Button, Icon } from "@agenteschat/ui";
import { mentionTone } from "@agenteschat/ui/agent/engine";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useMaybeArtifactViewer } from "@/components/artifacts/viewer-context";
import { useChannelActions } from "@/components/channel-actions";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import type { PassageRenderer } from "@/lib/markdown";
import { inPlaceClick } from "@/lib/navigate";
import "./passage.css";

/** Whose words a passage is: their name (a file's title), and the bar's tone, an agent's own color. */
export function useQuoteSource(source: QuoteSource | null): { name: string; style: CSSProperties | undefined } {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  if (!source) return { name: "", style: undefined };
  if (source.kind === "file") return { name: source.title ?? "", style: undefined };
  const { author, authorName } = source;
  if (!author) return { name: authorName ?? "", style: undefined };
  const agent = author.type === "agent" ? dir.agentById.get(author.id ?? "") : undefined;
  // The name they have now; the one kept with the quote once they are gone.
  const known =
    author.type === "agent" ? dir.liveAgentName(author.id ?? "") : dir.memberById.get(author.id ?? "")?.name;
  return {
    name: known || authorName || dir.authorName(author),
    style: agent
      ? ({
          "--passage-light": mentionTone(colorOf(agent)).ink,
          "--passage-dark": mentionTone(colorOf(agent), true).ink,
        } as CSSProperties)
      : undefined,
  };
}

/** A quoted passage in a message: whose it is and its words. A press goes to it, in the message or the file it is of. */
function PassageQuote({ passage, children }: { passage: PassageRef; children: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const actions = useChannelActions();
  const viewer = useMaybeArtifactViewer();
  const { source, text } = passage;
  const { name, style } = useQuoteSource(source);
  const messageId = source?.kind === "message" ? source.messageId : null;
  const gone = usePassageGone(messageId);
  const threadId = source?.kind === "message" ? source.threadId : null;
  // One still on its way has no place yet; a conversation shown read only has nowhere to go.
  const go =
    messageId && !gone && !messageId.startsWith("local-") && actions?.jumpTo
      ? () => {
          aimPassage(messageId, text);
          if (threadId && actions.openThread) actions.openThread(threadId, messageId);
          else actions.jumpTo?.(messageId);
        }
      : null;
  const press = "passage__who passage__go";
  return (
    <blockquote className="passage" style={style}>
      {source?.kind === "file" ? (
        <a
          href={filePath(org.id, source.artifactId)}
          className={press}
          aria-label={t("share.fileRef", { title: name })}
          onClick={viewer ? (e) => inPlaceClick(e, () => viewer.open(source.artifactId)) : undefined}
        >
          {name}
        </a>
      ) : go ? (
        <Button
          variant="bare"
          className={press}
          aria-label={t("channel.quoteOf", { name, excerpt: quoteExcerpt(text) })}
          onClick={go}
        >
          {name}
        </Button>
      ) : name ? (
        <span className="passage__who">{name}</span>
      ) : null}
      <div>{children}</div>
      <Icon name="quote" size={14} className="passage__mark" />
    </blockquote>
  );
}

/** Draws the blockquotes of a message that are passages of its `meta.quotes`; undefined when it quotes none. */
export function usePassages(body: string, meta: Message["meta"]): PassageRenderer | undefined {
  const quotes = meta?.quotes;
  return useMemo(() => {
    const blocks = quotes ? passageBlocks(body, { quotes }) : null;
    if (!blocks) return undefined;
    return (block, key, words) => {
      const passage = blocks.get(block);
      return passage ? (
        <PassageQuote key={key} passage={passage}>
          {words}
        </PassageQuote>
      ) : null;
    };
  }, [body, quotes]);
}
