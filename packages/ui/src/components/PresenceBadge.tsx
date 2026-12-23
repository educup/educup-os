import { useMemo } from "react";
import { cx } from "../cx";
import { type BadgePresence, type BadgeTone, badgeCells } from "../presence/badge";

export type { BadgePresence } from "../presence/badge";

export interface PresenceBadgeProps {
  presence: BadgePresence;
  /**
   * The pixel's side: `sm` 1 px (faces up to 36 px: the sidebar, lists, messages; 11 px with its ring), `lg` 1.5 px
   * (the profile cards' 56 px faces and larger).
   */
  size?: "sm" | "lg";
  /** The one-pixel ring in the surface's color (`--presence-ring`); off where the badge stands alone (a row's lead). */
  ring?: boolean;
  className?: string;
}

/** Drawn over the shape, which with a ring is all in its base tone. */
const OVER: readonly BadgeTone[] = ["light", "deep", "mark"];
/** The middle of an outline, in the ring's color: three lines two cells thick with no inside of their own to fill. */
const MIDDLE = "M3 4h5M3 6h5M3 7h5";
const CELL = { sm: 1, lg: 1.5 } as const;

/**
 * The presence badge (ADR 0084): the 9×9 pixel shape from `badgeCells` (the agents' body with its cut corner), in
 * their two-tone dither, with a white mark (busy: a bar, away: a clock, out of office: an arrow), an empty outline
 * for offline and a dotted one for hidden. One path per tone, and the ring is the shape's own stroke, one cell out
 * and under its fill: every face has a badge. The colors come from the stylesheet (`.ac-presence`), so it follows the
 * theme. Hidden from screen readers: words beside it say the presence.
 */
export function PresenceBadge({ presence, size = "sm", ring = true, className }: PresenceBadgeProps) {
  const { side, under, shape, over } = useMemo(() => {
    const { size: n, cells } = badgeCells(presence, ring);
    // The dotted outline has no pixel at its corners for the ring to be a cell out of: its ring is a path of its own.
    const stroked = ring && presence !== "hidden";
    const d = new Map<BadgeTone, string>();
    for (const c of cells) {
      const cell = `M${c.x} ${c.y}h1v1h-1z`;
      if (c.tone === "base" || (stroked && c.tone !== "ring")) d.set("base", `${d.get("base") ?? ""}${cell}`);
      if (c.tone !== "base") d.set(c.tone, `${d.get(c.tone) ?? ""}${cell}`);
    }
    return {
      side: n,
      under: ring && !stroked ? d.get("ring") : undefined,
      shape: `${d.get("base") ?? ""}${stroked && presence === "offline" ? MIDDLE : ""}`,
      over: OVER.flatMap((tone) => (d.has(tone) ? [[tone, d.get(tone) ?? ""] as const] : [])),
    };
  }, [presence, ring]);
  const px = side * CELL[size];
  return (
    <svg
      className={cx("ac-presence", className)}
      data-presence={presence}
      viewBox={`0 0 ${side} ${side}`}
      width={px}
      height={px}
      aria-hidden="true"
      focusable="false"
    >
      {under && <path className="ac-presence__under" d={under} />}
      <path className={ring && !under ? "ac-presence__base ac-presence__ring" : "ac-presence__base"} d={shape} />
      {over.map(([tone, d]) => (
        <path key={tone} className={`ac-presence__${tone}`} d={d} />
      ))}
    </svg>
  );
}
