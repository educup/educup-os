import { splitChannelRefs } from "@agenteschat/client/lib/channel-refs";
import { loneEmojis, splitEmojis } from "@agenteschat/client/lib/emoji-text";
import { loneIdRef, splitIdRefs } from "@agenteschat/client/lib/id-refs";
import { linkPill, sitePill } from "@agenteschat/client/lib/link-pills";
import {
  headingId,
  INLINE,
  MAX_ACTIVE_MENTION_MARKDOWN,
  type MdBlock,
  mentionTokens,
  parseMarkdown,
  parseWikiToken,
  plainInline,
  SAFE_URL,
  TASK_ITEM,
  taskLines,
} from "@agenteschat/client/lib/markdown";
import { parseFileLink, parseMessageLink } from "@agenteschat/client/lib/message-links";
import { splitPhones } from "@agenteschat/client/lib/phones";
import { CLOSE_QUOTE, OPEN_QUOTE, splitQuoted, wholeQuote } from "@agenteschat/client/lib/quoted-words";
import { t3Thread } from "@agenteschat/client/lib/t3-links";
import { BoundedMap } from "@agenteschat/ui";
import { memo, type ReactNode, type RefObject, useEffect, useMemo, useState } from "react";
import { AppLink } from "@/chat/AppLink";
import { FileRef } from "@/chat/FileRef";
import { LinkPill, SitePill } from "@/chat/LinkPill";
import { MessageRef } from "@/chat/MessageRef";
import { MermaidOrCode } from "@/components/artifacts/Mermaid";
import { ChartOrCode } from "@/components/ChartBlock";
import { CodeBlock } from "@/components/CodeBlock";
import { TableCard } from "@/components/TableCard";
import { t3ThreadHref } from "@/lib/desktop";
import { ownOrigins } from "@/lib/public-origin";
import { inAppPath } from "@/lib/web-push";

/**
 * A small, safe Markdown renderer for chat messages and artifact documents
 * (the parser is shared: `@agenteschat/client/lib/markdown`). It builds React
 * elements only: raw HTML in the source is shown as text, never interpreted.
 * Links allow http(s), mailto and a T3 Code thread (`t3Thread`). In messages, line breaks are kept and
 * @mentions become our mention chips.
 */
export * from "@agenteschat/client/lib/markdown";

export type MentionRenderer = (handle: string, key: string) => ReactNode;
/** `#name` (lower case): a channel link, or the text as written (`#Name`) when it means no channel. */
export type ChannelRenderer = (name: string, text: string, key: string) => ReactNode;
/** `[[Título]]` or `[[Título|texto]]`: how a wiki link shows (a chip, a dashed missing link…). */
export type WikiLinkRenderer = (title: string, label: string, key: string) => ReactNode;
/** `![[foto.png]]`: how an embed shows (`block` alone on its line, else inside a sentence). */
export type EmbedRenderer = (target: string, key: string, block: boolean) => ReactNode;
/**
 * An internal id in the words (`splitIdRefs`) or alone in a `code` span (`loneIdRef`): the pill of what it names, or
 * `text` as written (`shown`, the code span, when it was one).
 */
export type IdRenderer = (id: string, text: string, key: string, shown?: ReactNode) => ReactNode;
/** A blockquote by its block's place in the text, `words` as they read; null leaves it a plain one. */
export type PassageRenderer = (block: number, key: string, words: ReactNode) => ReactNode;

/**
 * Quotes keep the surrounding emphasis. Read references inside the marks so a leading @mention or
 * `#channel` still works.
 */
function withRefs(
  text: string,
  key: string,
  mention?: MentionRenderer,
  channel?: ChannelRenderer,
  idRef?: IdRenderer,
): ReactNode[] {
  const quoted = splitQuoted(text);
  if (quoted.length === 1 && !quoted[0]?.quoted) return refsIn(text, key, mention, channel, idRef);
  const out: ReactNode[] = [];
  let n = 0;
  for (const part of quoted) {
    const at = `${key}-q${n++}`;
    if (part.quoted) out.push(OPEN_QUOTE);
    out.push(...refsIn(part.text, at, mention, channel, idRef));
    if (part.quoted) out.push(CLOSE_QUOTE);
  }
  return out;
}

/** Internal ids first (`idRef`), then `#channel` references, then @mentions. */
function refsIn(
  text: string,
  key: string,
  mention?: MentionRenderer,
  channel?: ChannelRenderer,
  idRef?: IdRenderer,
): ReactNode[] {
  const parts = idRef ? splitIdRefs(text) : [];
  if (idRef && parts.some((p) => p.id !== undefined)) {
    return parts.flatMap((part, i) =>
      part.id === undefined
        ? refsIn(part.text, `${key}-x${i}`, mention, channel)
        : [idRef(part.id, part.text, `${key}-id${i}`)],
    );
  }
  if (!channel) return withMentions(text, key, mention);
  return splitChannelRefs(text).flatMap((part, i) =>
    part.name === undefined
      ? withMentions(part.text, `${key}-c${i}`, mention)
      : [channel(part.name, part.text, `${key}-ch${i}`)],
  );
}

function withMentions(text: string, key: string, mention?: MentionRenderer): ReactNode[] {
  if (!mention) return withPhones(text, key);
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of mentionTokens(text)) {
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    if (start > last) out.push(...withPhones(text.slice(last, start), `${key}-p${n}`));
    out.push(mention(m[2] ?? "", `${key}-m${n++}`));
    last = start + 1 + (m[2]?.length ?? 0);
  }
  if (last < text.length) out.push(...withPhones(text.slice(last), `${key}-p${n}`));
  return out;
}

/** Phone numbers in the words (`splitPhones`) as links that call them; the rest as `withRuns` reads it. */
function withPhones(text: string, key: string): ReactNode[] {
  const parts = splitPhones(text);
  if (parts.length === 1) return withRuns(text, key);
  const out: ReactNode[] = [];
  let n = 0;
  for (const part of parts) {
    const at = `${key}-w${n++}`;
    if (!part.tel) {
      out.push(...withRuns(part.text, at));
      continue;
    }
    out.push(
      <a key={at} href={part.tel} className="ac-link">
        {part.text}
      </a>,
    );
  }
  return out;
}

/** 32 or more characters with no space and a digit among them: a key, a hash or an id, never a word of a language. */
const RUN = /\S{32,}/g;

/**
 * A code-like run (`RUN`) in the words as its own span that breaks at any letter: it fills each line to the edge as one
 * block, where breaking only at its hyphens would leave ragged pieces and every line after cut mid-piece anyway.
 */
function withRuns(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(RUN)) {
    if (!/\d/.test(m[0])) continue;
    const at = m.index ?? 0;
    if (at > last) out.push(...withEmojis(text.slice(last, at), `${key}-t${at}`));
    out.push(
      <span key={`${key}-r${at}`} className="md-run">
        {m[0]}
      </span>,
    );
    last = at + m[0].length;
  }
  if (last < text.length) out.push(...withEmojis(text.slice(last), `${key}-t`));
  return out;
}

/** The emojis of the words apart (`splitEmojis`): a message draws them a step over its words. */
function withEmojis(text: string, key: string): ReactNode[] {
  return splitEmojis(text).map((part, i) =>
    part.emoji ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text, in order
      <span key={`${key}-e${i}`} className="md-emoji">
        {part.text}
      </span>
    ) : (
      part.text
    ),
  );
}

/**
 * A link opens in a new tab; one to a message or a file here (`parseMessageLink`, `parseFileLink`) is its pill, and any
 * other page here (`AppLink`) opens in this tab, both in the app. `bare`: an address written as it is, shown as its
 * service's pill when its shape is known (`linkPill`).
 */
function link(href: string, key: string, children: ReactNode, bare = false) {
  const message = parseMessageLink(href, ownOrigins());
  if (message) return <MessageRef key={key} link={message} />;
  const file = parseFileLink(href, ownOrigins());
  if (file) return <FileRef key={key} link={file} />;
  const pill = bare ? linkPill(href) : null;
  if (pill) return <LinkPill key={key} href={href} pill={pill} />;
  // Any other site written bare: its icon and a few words, as a known service's pill.
  const site = bare && !ownOrigins().some((o) => href.startsWith(o)) ? sitePill(href) : null;
  if (site) return <SitePill key={key} href={href} pill={site} />;
  const own = inAppPath(href, ownOrigins());
  if (own)
    return (
      <AppLink key={key} path={own} className="ac-link">
        {children}
      </AppLink>
    );
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="ac-link">
      {children}
    </a>
  );
}

export function renderInline(
  text: string,
  key = "i",
  mention?: MentionRenderer,
  wiki?: WikiLinkRenderer,
  embed?: EmbedRenderer,
  channel?: ChannelRenderer,
  /** Bare addresses as pills. Off in a link's words. */
  pills = true,
  idRef?: IdRenderer,
): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  const inner = (t: string, k: string) => renderInline(t, k, mention, wiki, embed, channel, pills, idRef);
  while (rest) {
    const m = rest.match(INLINE);
    if (!m || m.index === undefined) {
      out.push(...withRefs(rest, `${key}-t${n}`, mention, channel, idRef));
      break;
    }
    const tok = m[0];
    // The text before this token keeps the key it had as the trailing text, so its words stay on screen as they are;
    // the text after takes the next one. Two pieces with one key leave the old words behind in the DOM.
    const textKey = `${key}-t${n}`;
    const k = `${key}-${n++}`;
    // `![[…]]` inside a sentence: the "!" belongs to the embed.
    const isEmbed = Boolean(m[6] && embed && m.index > 0 && rest[m.index - 1] === "!");
    const before = rest.slice(0, isEmbed ? m.index - 1 : m.index);
    if (before) out.push(...withRefs(before, textKey, mention, channel, idRef));
    if (isEmbed && embed) {
      out.push(embed(parseWikiToken(tok).title, k, false));
      rest = rest.slice(m.index + tok.length);
      continue;
    }
    if (m[1]) {
      const code = (
        <code key={k} className="ac-inlinecode">
          {tok.slice(1, -1)}
        </code>
      );
      const id = idRef ? loneIdRef(tok.slice(1, -1)) : null;
      out.push(id && idRef ? idRef(id, tok.slice(1, -1), k, code) : code);
    } else if (m[2]) out.push(<strong key={k}>{inner(tok.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inner(tok.slice(1, -1), k)}</em>);
    else if (m[7]) out.push(<del key={k}>{inner(tok.slice(2, -2), k)}</del>);
    else if (m[4]) {
      const parts = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const href = parts?.[2] ?? "";
      const label = parts?.[1] ?? "";
      const own = renderInline(label, k, undefined, wiki, undefined, undefined, false);
      const t3 = t3Thread(href);
      if (t3) {
        const open = t3ThreadHref(t3);
        out.push(
          <a
            key={k}
            href={open}
            className="ac-link"
            // An app's address opens the app; in a new tab it would leave that tab blank.
            {...(open === t3.web ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {own}
          </a>,
        );
      } else out.push(SAFE_URL.test(href) ? link(href, k, own, pills && label === href) : tok);
    } else if (m[6]) {
      const { title, label } = parseWikiToken(tok);
      out.push(
        wiki ? (
          wiki(title, label, k)
        ) : (
          <span key={k} className="wiki-link">
            {label}
          </span>
        ),
      );
    } else out.push(link(tok, k, tok, pills));
    rest = rest.slice(m.index + tok.length);
  }
  return out;
}

/**
 * An agent's own words on a card (its reason, a question, a summary, a value it wrote) as formatted text: code between
 * backticks, bold, links, never address pills. A node passes through as it is.
 */
export function inlineWords(words: ReactNode, key = "w"): ReactNode {
  return typeof words === "string"
    ? renderInline(words, key, undefined, undefined, undefined, undefined, false)
    : words;
}

export interface MarkdownProps {
  source: string;
  /**
   * `document` (artifacts): real headings, wrapped in `.md`.
   * `message` (chat): line breaks kept, headings as bold lines, no wrapper.
   */
  variant?: "document" | "message";
  mention?: MentionRenderer;
  /** `#channel` references (chat); without it they stay text. */
  channel?: ChannelRenderer;
  wikiLink?: WikiLinkRenderer;
  /** Obsidian embeds (`![[file]]`); without it they show as a plain link. */
  embed?: EmbedRenderer;
  /** Internal ids in the words (what agents write: chat, tasks, the wiki); without it they stay text. */
  idRef?: IdRenderer;
  /** A message's blockquotes that quote a passage with a known source. */
  passage?: PassageRenderer | undefined;
  /** Skip a leading `# Title` equal to this (the page shows the title itself). */
  title?: string;
  /** The first lines of a page (a link's hover card): its ```mermaid blocks stay code, the cut may have split one. */
  excerpt?: boolean;
  /** Only its first blocks: a long page's first screens, drawn before the rest. */
  first?: number;
  /** Added to the wrapper. */
  className?: string;
  /** The blocks without a wrapper of their own: a `<details>`'s body, inside its parent's. */
  bare?: boolean;
  /**
   * A long text is built in parts, a part per frame: its first screens in its first frame, the rest under them right
   * after. Read when it is first drawn. Only where its start is what shows (a long answer lands by its first line).
   */
  inParts?: boolean;
  /** Gets the root the text stands in (none with `bare`). */
  root?: RefObject<HTMLDivElement | null> | null;
  /** Single line breaks kept (a message's reading) in a document too; a message keeps them always. */
  breaks?: boolean;
  /** Its task boxes tick and clear: the box on this line of the source was pressed (`toggleTask` in the wiki's lib). */
  onToggleTask?: (line: number) => void;

  /** What stands for quote lines (their words, without the "> "), when they are more than the writer's own; else null. */
  quote?: (words: string) => ReactNode;
}

const CALLOUT = /^\[!([\w-]+)\][+-]?\s*(.*)$/i;
/**
 * Texts parsed already, by source: a row drawn again (the conversation opened again, scrolled back to) shows its
 * words without parsing them again. Never mutated. Weighed by characters, not texts: the wiki editor's preview parses
 * its whole page again at every key, and each of those versions would stay.
 */
export const PARSED_CHARS = 1_000_000;
const PARSED = new BoundedMap<string, ReturnType<typeof parseMarkdown>>(PARSED_CHARS, (key) => key.length);
export function parsedMarkdown(source: string, breaks: boolean) {
  const key = `${breaks ? "m" : "d"}${source}`;
  let blocks = PARSED.get(key);
  if (!blocks) {
    blocks = parseMarkdown(source, { breaks, details: true });
    PARSED.set(key, blocks);
  }
  return blocks;
}

/** Obsidian's callout kinds, in our three looks. */
const calloutKind = (kind: string) =>
  /^(warning|caution|attention|danger|error|bug|failure|fail|missing|important)$/.test(kind)
    ? "warning"
    : /^(tip|hint|success|check|done)$/.test(kind)
      ? "tip"
      : "note";

type Blocks = ReturnType<typeof parseMarkdown>;
/** What the blocks of a text are drawn with: the same for each of its parts. */
type BlockLook = Pick<
  MarkdownProps,
  "mention" | "channel" | "wikiLink" | "embed" | "idRef" | "quote" | "passage" | "excerpt" | "breaks" | "onToggleTask"
> & {
  variant: "document" | "message";
};

/** Some blocks of a text, from its `from`th on: drawn again only when one of them, or how they look, changes. */
const BlockRun = memo(function BlockRun({
  blocks,
  from,
  variant,
  mention,
  channel,
  wikiLink,
  embed,
  idRef,
  quote,
  passage,
  excerpt,
  breaks,
  onToggleTask,
  taskAt,
  tasksBefore,
}: { blocks: Blocks; from: number; taskAt?: readonly number[]; tasksBefore: number } & BlockLook): ReactNode {
  const message = variant === "message";
  const inline = (text: string, k: string) =>
    renderInline(text, k, mention, wikiLink, embed, channel, undefined, idRef);
  const quoteInline = (text: string, k: string) =>
    renderInline(text, k, undefined, wikiLink, embed, channel, undefined, idRef);
  // The boxes in the order `taskLines` counts them (the lists' own, in reading order), and the line of each.
  let tasks = tasksBefore;
  /** An item, and under it the items nested in it (`kids`, drawn after its own box is counted). */
  const item = (text: string, k: string, kids: () => ReactNode) => {
    // "- [ ] tarefa" / "- [x] feita": a task with our own box, which ticks when the text lets it.
    const task = text.match(TASK_ITEM);
    if (!task) {
      return (
        <li key={k}>
          {inline(text, k)}
          {kids()}
        </li>
      );
    }
    const done = task[1] !== " ";
    const line = taskAt?.[tasks++];
    const words = task[2] ?? "";
    return (
      <li key={k} className="md__task" data-done={done || undefined}>
        {onToggleTask && line !== undefined ? (
          // biome-ignore lint/a11y/useSemanticElements: the reader's own drawn box (`.md__task-box`), which a native input can't wear
          <button
            type="button"
            role="checkbox"
            aria-checked={done}
            aria-label={plainInline(words)}
            className="md__task-box"
            onClick={(e) => {
              // Inside a field that opens its editor on a press: the box only ticks.
              e.stopPropagation();
              onToggleTask(line);
            }}
          />
        ) : (
          <span className="md__task-box" role="img" aria-label={done ? "✓" : "○"} />
        )}
        <span className="md__task-text">{inline(words, k)}</span>
        {kids()}
      </li>
    );
  };
  /** A list's items from `start` to `to` at `depth`, each with the deeper ones after it nested inside it. */
  const items = (b: Extract<MdBlock, { type: "list" }>, k: string, start: number, to: number, depth: number) => {
    const level = (j: number) => b.nest?.[j]?.level ?? 0;
    const out: ReactNode[] = [];
    for (let j = start; j < to; ) {
      let end = j + 1;
      while (end < to && level(end) > depth) end++;
      const sub = j + 1;
      const last = end;
      out.push(
        item(b.items[j] ?? "", `${k}-${j}`, () => {
          if (last === sub) return null;
          const L = b.nest?.[sub]?.ordered ? "ol" : "ul";
          const start = b.nest?.[sub]?.start;
          return (
            <L
              start={start}
              style={message && start !== undefined ? { counterReset: `md-ol ${start - 1}` } : undefined}
            >
              {items(b, k, sub, last, depth + 1)}
            </L>
          );
        }),
      );
      j = end;
    }
    return out;
  };
  return blocks.map((b, i) => {
    const k = `b${from + i}`;
    switch (b.type) {
      case "heading": {
        if (message) {
          // Opens a section (more air above), still a bold line rather than a document heading.
          return (
            <p key={k} className="md__h">
              <strong>{inline(b.text, k)}</strong>
            </p>
          );
        }
        const H = `h${Math.min(6, b.level + 1)}` as "h2";
        return (
          <H key={k} id={`h-${headingId(b.text)}`}>
            {inline(b.text, k)}
          </H>
        );
      }
      case "paragraph": {
        // In a message, a paragraph that is one quotation (a message the agent sent, a caption) reads as a quote, its
        // marks left out.
        const quoted = message ? wholeQuote(b.text) : null;
        if (quoted) return <blockquote key={k}>{quoteInline(quoted, k)}</blockquote>;
        return <p key={k}>{inline(b.text, k)}</p>;
      }
      case "code": {
        const lang = b.lang.toLowerCase();
        if (lang === "chart") return <ChartOrCode key={k} text={b.text} />;
        if (lang === "mermaid" && !excerpt) return <MermaidOrCode key={k} text={b.text} />;
        return <CodeBlock key={k} lang={b.lang} text={b.text} />;
      }
      case "list": {
        const L = b.ordered ? "ol" : "ul";
        // A message draws its own numbers (layout.css `.md--message ol`): its counter starts where the list does.
        const numbered =
          message && b.ordered && b.start !== undefined ? { counterReset: `md-ol ${b.start - 1}` } : undefined;
        return (
          <L key={k} start={b.start} style={numbered}>
            {items(b, k, 0, b.items.length, 0)}
          </L>
        );
      }
      case "quote": {
        // "> [!note] Título" + lines → a callout (neutral card with an icon), as in Obsidian.
        const callout = (b.lines[0] ?? "").match(CALLOUT);
        if (callout && !message) {
          const kind = calloutKind((callout[1] ?? "note").toLowerCase());
          const rest = b.lines.slice(1).join(" ").trim();
          return (
            <aside key={k} className="md__callout" data-kind={kind}>
              {callout[2] ? <b className="md__callout-title">{inline(callout[2], `${k}t`)}</b> : null}
              {rest ? <span className="md__callout-body">{inline(rest, `${k}b`)}</span> : null}
            </aside>
          );
        }
        const original = quote?.(b.lines.join("\n"));
        if (original)
          return (
            <blockquote key={k} className="md__original">
              {original}
            </blockquote>
          );
        const words = quoteInline(b.text, k);
        return passage?.(from + i, k, words) ?? <blockquote key={k}>{words}</blockquote>;
      }
      case "embed":
        return embed ? embed(b.target, k, true) : <p key={k}>{inline(`[[${b.target}]]`, k)}</p>;
      case "rule":
        return <hr key={k} />;
      case "details":
        // Closed until the reader opens it (ADR 0147): what only some want to read.
        return (
          <details key={k} className="md__details">
            <summary>{b.summary ? inline(b.summary, `${k}s`) : "…"}</summary>
            <Markdown
              source={b.body}
              variant={variant}
              mention={mention}
              channel={channel}
              wikiLink={wikiLink}
              embed={embed}
              idRef={idRef}
              excerpt={excerpt}
              breaks={breaks}
              bare
            />
          </details>
        );
      case "table":
        return <TableCard key={k} header={b.header} rows={b.rows} align={b.align} inline={inline} preview={message} />;
    }
    return null;
  });
});

/** How many task boxes the lists of `blocks` draw. */
const tasksIn = (blocks: Blocks) =>
  blocks.reduce((n, b) => n + (b.type === "list" ? b.items.filter((item) => TASK_ITEM.test(item)).length : 0), 0);

/** The least height a block takes (px), read from its text: lines of 110 letters, 20 px each. */
function leastHeight(b: Blocks[number]): number {
  const lines = (text: string) => Math.ceil(text.length / 110) * 20;
  switch (b.type) {
    case "heading":
    case "paragraph":
      return lines(b.text);
    case "quote":
      return lines(b.text);
    case "list":
      return b.items.reduce((n, item) => n + lines(item), 0);
    // A long one shows its start alone, in a card.
    case "code":
      return Math.min(200, b.text.split("\n").length * 18);
    case "table":
      return Math.min(8, b.rows.length) * 28;
    default:
      return 0;
  }
}

/**
 * A long text cut into parts: the first at least `first` px tall, whatever its width, each of the others `PART_PX`. One
 * part when it isn't longer than that.
 */
export const PART_PX = 1200;
export function partsOf(blocks: Blocks, first: number): { from: number; blocks: Blocks }[] {
  const parts: { from: number; blocks: Blocks }[] = [];
  let from = 0;
  let height = 0;
  blocks.forEach((b, i) => {
    height += leastHeight(b);
    if (height < (parts.length === 0 ? first : PART_PX)) return;
    parts.push({ from, blocks: blocks.slice(from, i + 1) });
    from = i + 1;
    height = 0;
  });
  if (from < blocks.length || parts.length === 0) parts.push({ from, blocks: blocks.slice(from) });
  return parts;
}

/** Runs `fn` once what was just drawn is on the glass; soon even where no frame comes (a tab behind). */
function afterPaint(fn: () => void): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    fn();
  };
  const late = setTimeout(once, 200);
  let soon: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    soon = setTimeout(once, 0);
  });
  return () => {
    done = true;
    clearTimeout(late);
    clearTimeout(soon);
    cancelAnimationFrame(frame);
  };
}

export function Markdown({
  source,
  variant = "document",
  mention,
  channel,
  wikiLink,
  embed,
  idRef,
  quote,
  passage,
  title,
  excerpt,
  className,
  bare,
  first: only,
  inParts = false,
  root,
  breaks,
  onToggleTask,
}: MarkdownProps) {
  const message = variant === "message";
  const lineBreaks = message || Boolean(breaks);
  const activeMention = message && source.length > MAX_ACTIVE_MENTION_MARKDOWN ? undefined : mention;
  // Parsed once per source (a streaming row re-renders every reveal frame); never mutated.
  const all = useMemo(() => parsedMarkdown(source, lineBreaks), [source, lineBreaks]);
  const [first] = all;
  const titled = Boolean(title && first?.type === "heading" && first.level === 1 && first.text.trim() === title.trim());
  const parsed = useMemo(() => {
    const body = titled ? all.slice(1) : all;
    return only === undefined ? body : body.slice(0, only);
  }, [all, titled, only]);
  const look: BlockLook = {
    variant,
    mention: activeMention,
    channel,
    wikiLink,
    embed,
    idRef,
    quote,
    passage,
    excerpt,
    breaks,
    onToggleTask,
  };
  // Its first part taller than any screen and than a message cut at "Ver mais" (`LONG_MESSAGE.over`): what decides how
  // it lands reads the same as with all of it.
  const [firstPx] = useState(() => (inParts ? Math.max(1300, window.innerHeight * 1.5) : Number.POSITIVE_INFINITY));
  const parts = useMemo(() => partsOf(parsed, firstPx), [parsed, firstPx]);
  const [shown, setShown] = useState(1);
  const more = shown < parts.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: each part drawn asks for the next one
  useEffect(() => (more ? afterPaint(() => setShown((n) => n + 1)) : undefined), [more, shown]);
  const ticks = Boolean(onToggleTask);
  const taskAt = useMemo(() => (ticks ? taskLines(source) : undefined), [ticks, source]);
  const blocks = parts
    .slice(0, shown)
    .map((part) => (
      <BlockRun
        key={part.from}
        blocks={part.blocks}
        from={part.from}
        taskAt={taskAt}
        tasksBefore={taskAt ? tasksIn(parsed.slice(0, part.from)) : 0}
        {...look}
      />
    ));
  if (bare) return <>{blocks}</>;
  const extra = className ? ` ${className}` : "";
  // One to three emojis and nothing else: they are the message, so they draw large, the fewer the larger.
  return message ? (
    <div ref={root} className={`md md--message${extra}`} data-emojis={loneEmojis(source) || undefined}>
      {blocks}
    </div>
  ) : (
    <div ref={root} className={`md${extra}`}>
      {blocks}
    </div>
  );
}
