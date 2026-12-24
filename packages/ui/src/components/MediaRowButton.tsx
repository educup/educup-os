import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../cx";
import { Spinner } from "./Skeleton";

export interface MediaRowButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "name"> {
  /** A face (an agent's, a person's) or a tile, at the row's face size. */
  face: ReactNode;
  name: ReactNode;
  /** Quiet words on the name's line (a role). */
  meta?: ReactNode;
  /** Its action runs: off, with the kit's loader at the end of the name's line. */
  busy?: boolean;
}

/**
 * A list row that is one action (invite this agent): MediaRow's face, then the name and its line, the whole row a
 * button with the soft plate under the pointer. A name and role on one line centre on the face; once they wrap, the
 * first line's capitals start level with the face's top. Every row keeps room for the loader at the end of the name's
 * first line, so a row that turns busy never moves a word; it stays, off, as the rows around it are while its action
 * runs (`Locked`).
 */
export function MediaRowButton({
  face,
  name,
  meta,
  busy = false,
  className,
  disabled,
  type = "button",
  ...rest
}: MediaRowButtonProps) {
  return (
    <button
      type={type}
      className={cx("ac-mediarow ac-mediarow--button", className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      <span className="ac-mediarow__face">{face}</span>
      <span className="ac-mediarow__head">
        <b>{name}</b>
        {meta && <span className="ac-mediarow__meta">{meta}</span>}
        <span className="ac-mediarow__busy" aria-hidden="true">
          {busy && <Spinner size={14} />}
        </span>
      </span>
      <span className="ac-mediarow__end" aria-hidden="true" />
    </button>
  );
}
