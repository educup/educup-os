/**
 * Emojis inside a message's words, for both apps: which pieces of a text are emojis, so they draw a step over the
 * words, and whether a message is only a few of them, which draws them large.
 *
 * One emoji is a flag, a keycap, or a picture with its skin tone and whatever joins it (a family, a profession). A sign
 * the systems draw as text (©, ™, a bare ☎) is a word until its writer asks for its picture (U+FE0F). Spelled out: the
 * phone's engine has no `\p{RGI_Emoji}`.
 */
const PICTURE = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=\uFE0F|\p{Emoji_Modifier}))(?:\uFE0F|\p{Emoji_Modifier})?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*`;
const EMOJI = String.raw`(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|${PICTURE})`;
const RUN = new RegExp(`${EMOJI}+`, "gu");
const ONE = new RegExp(EMOJI, "gu");

export interface EmojiPart {
  text: string;
  emoji?: true;
}

/** The text in pieces, its emojis apart. Emojis side by side are one piece. */
export function splitEmojis(text: string): EmojiPart[] {
  const out: EmojiPart[] = [];
  let last = 0;
  for (const m of text.matchAll(RUN)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[0], emoji: true });
    last = m.index + m[0].length;
  }
  if (last < text.length || out.length === 0) out.push({ text: text.slice(last) });
  return out;
}

/** The most emojis a message made only of them shows large. */
export const LONE_EMOJIS_MAX = 3;
/** Past this many characters no three emojis fit: a long message is never searched. */
const LONE_CHARS = 120;

/** How many emojis a message is, when it is one to three of them and nothing else but spaces. 0 for any other. */
export function loneEmojis(body: string): 0 | 1 | 2 | 3 {
  const text = body.trim();
  if (!text || text.length > LONE_CHARS || text.replace(ONE, "").trim()) return 0;
  const count = text.match(ONE)?.length ?? 0;
  return count <= LONE_EMOJIS_MAX ? (count as 0 | 1 | 2 | 3) : 0;
}
