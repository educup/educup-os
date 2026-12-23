import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

/**
 * Calls `onMove` when the address becomes another than it was as this mounted: the page (`pathname`), or any of it
 * (`href`, its search too). For what is open over a page and closes when the page changes: mounted while it is open,
 * so what holds it doesn't follow the address, and draw on every navigation, while nothing is.
 */
export function OnMove({ of, onMove }: { of: "pathname" | "href"; onMove: () => void }) {
  const now = useRouterState({ select: (s) => s.location[of] });
  const from = useRef(now);
  useEffect(() => {
    if (from.current === now) return;
    from.current = now;
    onMove();
  }, [now, onMove]);
  return null;
}
