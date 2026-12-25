import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from "react";
import { chipTones } from "../chip-tones";
import { cx } from "../cx";
import { glyph, type IconName } from "../icons/Icon";

export type ChipTone = "neutral" | "waiting" | "done" | "info" | "saving";

export interface ChipProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  /** A short category beside the subject of a dense list row. */
  size?: "sm";
  /** A state is said with an icon and a word, never a colored dot; a value ("Issue: ACME-177") goes without. */
  icon?: IconName;
  /** In place of the icon: e.g. a `PixelSpinner` in the working agent's color. */
  lead?: ReactNode;
  /**
   * `waiting` (attention) only for what waits on a person; `info` for a mark that points one out ("Recomendado");
   * `saving` for money taken off a price ("−10% for 12 months").
   */
  tone?: ChipTone;
  /**
   * A value with a color of its own (a task's stage, priority or label, as GitHub draws them): one of the agents'
   * colors or `#rrggbb`, its words always readable on it. Null is the gray of the same look, for one with none.
   */
  color?: string | null;
  children: ReactNode;
}

/** The chip's color in both themes: the sheet takes the one on screen. */
function colorVars(color: string | null): CSSProperties {
  const light = chipTones(color, "light");
  const dark = chipTones(color, "dark");
  return {
    "--chip-light-fill": light.fill,
    "--chip-light-line": light.line,
    "--chip-light-ink": light.ink,
    "--chip-dark-fill": dark.fill,
    "--chip-dark-line": dark.line,
    "--chip-dark-ink": dark.ink,
  } as CSSProperties;
}

export function Chip({ icon, lead, size, tone = "neutral", color, className, style, children, ...rest }: ChipProps) {
  const colored = color !== undefined;
  return (
    <span
      className={cx(
        "ac-chip",
        size === "sm" && "ac-chip--sm",
        tone !== "neutral" && `ac-chip--${tone}`,
        colored && "ac-chip--color",
        className,
      )}
      style={colored ? { ...colorVars(color), ...style } : style}
      {...rest}
    >
      {lead ?? (icon && glyph({ name: icon, size: 14 }))}
      <span className="ac-chip__text">{children}</span>
    </span>
  );
}

/**
 * A chip that does something (a cargo row's Todos chip opens "Quem pode…"): the chip's look on a button, a plate on
 * hover and the focus ring. A chip that only says something stays a `Chip`.
 */
export function ChipButton({
  icon,
  lead,
  className,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & {
  icon?: IconName;
  lead?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button type="button" className={cx("ac-chip ac-chip--button", className)} {...rest}>
      {lead ?? (icon && glyph({ name: icon, size: 14 }))}
      <span className="ac-chip__text">{children}</span>
    </button>
  );
}

/**
 * The one neutral count chip ("Missões 1", the sidebar's Threads, the
 * channel's "Threads 4", filter chips): a fixed-height pill, the number
 * centered on its box (line-height 1, tabular figures), never on the text
 * baseline. `strong`: the filled neutral look of a chosen chip.
 */
export function CountChip({
  className,
  size,
  strong,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { size?: "sm"; strong?: boolean }) {
  return (
    <span
      className={cx("ac-countchip", size === "sm" && "ac-countchip--sm", strong && "ac-countchip--strong", className)}
      {...rest}
    />
  );
}

/** Counter badge, e.g. pending approvals in the sidebar. */
export function CountBadge({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx("ac-count", className)} {...rest} />;
}
