import {
  EMOJI_CATEGORIES,
  EMOJIS,
  type EmojiCategoryId,
  type EmojiEntry,
  emojiEntry,
} from "@agenteschat/ui/emoji-data";

/** The phone's emoji picker (ADR 0091), its pure rules: the last ones used, and where each emoji lies in the scroll. */

/** The last emoji used here lead the picker, this many. */
export const RECENT_EMOJI = 16;
/** A finger's cell at least (points): the row holds as many as fit, sharing its width. */
export const EMOJI_CELL = 44;
/** Rows stay mounted this far past what shows (points). */
const AHEAD = 240;

export type EmojiSectionId = "recent" | EmojiCategoryId;

export interface EmojiSection {
  id: EmojiSectionId | "results";
  items: readonly EmojiEntry[];
}

/** The stored list (JSON, newest first); empty when there is none or it can't be read. */
export function recentEmoji(stored: string | null | undefined): string[] {
  try {
    const list: unknown = stored ? JSON.parse(stored) : [];
    return Array.isArray(list) ? list.filter((e): e is string => typeof e === "string").slice(0, RECENT_EMOJI) : [];
  } catch {
    return [];
  }
}

/** The stored list with `emoji` first, once. */
export const withRecentEmoji = (recent: readonly string[], emoji: string) =>
  [emoji, ...recent.filter((e) => e !== emoji)].slice(0, RECENT_EMOJI);

/** The sections with no search: the last used (where there are some), then each category. */
export function emojiSections(recent: readonly string[]): EmojiSection[] {
  const used = recent.flatMap((e) => emojiEntry(e) ?? []);
  return [
    ...(used.length > 0 ? [{ id: "recent" as const, items: used }] : []),
    ...EMOJI_CATEGORIES.map((id) => ({ id, items: EMOJIS.filter((e) => e.category === id) })),
  ];
}

/** A line of the scroll at its place: a section's heading, or a row of its emoji. */
export type EmojiLine = { key: string; section: EmojiSection["id"]; y: number; height: number } & (
  | { kind: "heading" }
  | { kind: "row"; items: readonly EmojiEntry[] }
);

/** Every line in `room` points of width, `heading` points a heading; `height` is the whole scroll's. */
export function emojiLines(sections: readonly EmojiSection[], room: number, heading: number) {
  const columns = Math.max(1, Math.floor(room / EMOJI_CELL));
  const lines: EmojiLine[] = [];
  let y = 0;
  for (const { id, items } of sections) {
    if (items.length === 0) continue;
    lines.push({ kind: "heading", key: id, section: id, y, height: heading });
    y += heading;
    for (let i = 0; i < items.length; i += columns) {
      const row = items.slice(i, i + columns);
      lines.push({ kind: "row", key: `${id}-${i}`, section: id, y, height: EMOJI_CELL, items: row });
      y += EMOJI_CELL;
    }
  }
  return { lines, columns, height: y };
}

/** The lines to mount, scrolled to `top` in a view `viewport` tall. */
export const emojiLinesNear = (lines: readonly EmojiLine[], top: number, viewport: number) =>
  lines.filter((line) => line.y + line.height >= top - AHEAD && line.y <= top + viewport + AHEAD);

/** The section at the top of what shows. */
export const emojiSectionAt = (lines: readonly EmojiLine[], top: number) =>
  lines.findLast((line) => line.y <= top + 1)?.section ?? lines[0]?.section;

/** The picked emoji at the field's caret, the caret after them. */
export const insertEmoji = (text: string, caret: number, emoji: string) => ({
  text: text.slice(0, caret) + emoji + text.slice(caret),
  caret: caret + emoji.length,
});
