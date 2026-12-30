/** Plain text is canonical. Only explicit, non-overlapping ranges can carry presentation.
 * Use UTF-16 offsets, as reported by textareas and native input selections. */
export function teamExample(p: {
  type: string;
  role: string;
  redacted: boolean;
  body: string;
  ai: boolean;
  delivery?: string;
  authorId: string | null;
}) {
  return (
    p.role === "admin" &&
    !!p.authorId &&
    !p.ai &&
    !p.redacted &&
    ["comment", "reply", "message"].includes(p.type) &&
    !!p.body.trim() &&
    p.body.length <= 6000 &&
    !["failed", "bounced"].includes(p.delivery ?? "")
  );
}

export const styles = ["bold", "italic", "link"] as const;
export type Range = { start: number; end: number };
export type Mark = Range & { style: (typeof styles)[number] };
const splitsPair = (s: string, n: number) =>
  n > 0 && n < s.length && /[\ud800-\udbff]/.test(s.charAt(n - 1)) && /[\udc00-\udfff]/.test(s.charAt(n));
export function isLink(value: string) {
  if (!/^https:\/\//i.test(value) || /[\s\p{Cc}\p{Cf}<>"'\\]/u.test(value) || value.length > 1000) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}
export function marksValid(body: string, marks: readonly Mark[]) {
  if (marks.length > 100) return false;
  let end = 0;
  for (const m of marks) {
    if (
      !Number.isInteger(m.start) ||
      !Number.isInteger(m.end) ||
      m.start < end ||
      m.end <= m.start ||
      m.end > body.length ||
      splitsPair(body, m.start) ||
      splitsPair(body, m.end) ||
      !styles.includes(m.style) ||
      (m.style === "link" && !isLink(body.slice(m.start, m.end)))
    )
      return false;
    end = m.end;
  }
  return true;
}
/** A renderer receives the same text and visible URL on all platforms. */
export function textRuns(text: string, marks?: readonly Mark[]) {
  const runs: { at: number; value: string; style?: Mark["style"] }[] = [];
  let cursor = 0;
  if (marks && marksValid(text, marks)) {
    for (const m of marks) {
      if (cursor < m.start) runs.push({ at: cursor, value: text.slice(cursor, m.start) });
      runs.push({ at: m.start, value: text.slice(m.start, m.end), style: m.style });
      cursor = m.end;
    }
  }
  if (cursor < text.length) runs.push({ at: cursor, value: text.slice(cursor) });
  return runs;
}
