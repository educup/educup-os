import { isLink, type Mark, marksValid, type Range } from "@agenteschat/ui/support-writing";
import { useRef, useState } from "react";
import type { Word } from "./support-words";

export type Written = { text: string; marks: Mark[] };
export type Formatting = "bullet" | "numbered" | "quote" | "remove" | Mark["style"];
export function rebaseMarks(previous: Written, text: string) {
  const old = previous.text;
  if (!previous.marks.length || old === text) return previous.marks;
  let start = 0;
  while (start < old.length && old[start] === text[start]) start++;
  let end = old.length;
  const offset = text.length - old.length;
  while (end > start && end + offset > start && old[end - 1] === text[end + offset - 1]) end--;
  // Drop styling on edited ranges rather than applying it to different words
  // or silently moving a link. Preserve untouched ranges on either side.
  const result = previous.marks.flatMap((m) => {
    if (m.end <= start) return [m];
    if (m.start >= end) return [{ ...m, start: m.start + offset, end: m.end + offset }];
    return [];
  });
  return marksValid(text, result) ? result : [];
}
export function deliveryMarks({ text, marks }: Written) {
  const lead = text.length - text.trimStart().length;
  const body = text.trim();
  const clipped = marks.flatMap((m) => {
    const start = Math.max(0, m.start - lead),
      end = Math.min(body.length, m.end - lead);
    return start < end ? [{ ...m, start, end }] : [];
  });
  return clipped.length ? { marks: clipped } : {};
}
export function applyFormatting(w: Written, selection: Range, style: Formatting, limit: number): Written | Word {
  const { text, marks } = w;
  let start = Math.max(0, Math.min(selection.start, text.length));
  let end = Math.min(text.length, Math.max(selection.end, start));
  if (style === "bullet" || style === "numbered" || style === "quote") {
    start = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
    const after = text.indexOf("\n", end > start && text[end - 1] === "\n" ? end - 1 : end);
    end = after < 0 ? text.length : after;
    const lines = text.slice(start, end).split("\n");
    const prefix = (i: number) => (style === "bullet" ? "• " : style === "quote" ? "› " : i + 1 + ". ");
    const clear = lines.every((line, i) => line.startsWith(prefix(i)));
    const block = lines
      .map((s, i) => (clear ? s.slice(prefix(i).length) : prefix(i) + s.replace(/^(?:•|›|\d+\.) /u, "")))
      .join("\n");
    const next = text.slice(0, start) + block + text.slice(end);
    if (next.length > limit) return "formatLong";
    return { text: next, marks: rebaseMarks(w, next) };
  }
  if (style === "remove" && start === end) return { text, marks: [] };
  if (start === end || !text.slice(start, end).trim()) return "selectTextFirst";
  const selected = text.slice(start, end);
  start += selected.length - selected.trimStart().length;
  end = start + selected.trim().length;
  if (style === "link" && !isLink(text.slice(start, end))) return "selectVisibleLink";
  const next = marks.filter((m) => m.start >= end || m.end <= start);
  if (style !== "remove" && !marks.some((m) => m.start === start && m.end === end && m.style === style))
    next.push({ start, end, style });
  next.sort((a, b) => a.start - b.start);
  return marksValid(text, next) ? { text, marks: next } : "formatLimit";
}
const blockButtons = [
  ["bullet", "formatBullet", "•"],
  ["numbered", "formatNumbered", "1."],
  ["quote", "formatQuote", "›"],
] as const;
const inlineButtons = [
  ["bold", "formatBold", "B"],
  ["italic", "formatItalic", "I"],
  ["link", "formatLink", "↗"],
] as const;
export function useWriting(w: Written, write: (next: Written) => void, rich: boolean, limit = 25000) {
  const range = useRef<Range | undefined>(undefined);
  const [open, toggle] = useState(false);
  const [issue, warn] = useState<Word>();
  const select = (value: Range) => {
    range.current = value;
  };
  const apply = (key: Formatting) => {
    const at = { start: w.text.length, end: w.text.length };
    const result = applyFormatting(w, range.current ?? at, key, limit);
    if (typeof result === "string") {
      warn(result);
      return;
    }
    warn(undefined);
    if (result.text !== w.text) range.current = undefined;
    write(result);
  };
  return {
    open,
    toggle,
    apply,
    issue,
    rich,
    select,
    controls: rich
      ? [...inlineButtons, ...blockButtons, ...(w.marks.length ? [["remove", "formatReset", "×"] as const] : [])]
      : blockButtons,
  };
}
export type Writer = ReturnType<typeof useWriting>;
