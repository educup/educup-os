import { useCallback, useState } from "react";

/** The browser windows variable-height rows with content-visibility. Drop decorative live faces
 * while skipped, retaining the actual controls, text and selection for keyboard navigation and find. */
export function useRowPaint() {
  const [skipped, setSkipped] = useState(false);
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const changed = (event: Event) => {
      if (event.target === node && "skipped" in event) setSkipped(event.skipped === true);
    };
    node.addEventListener("contentvisibilityautostatechange", changed);
    return () => node.removeEventListener("contentvisibilityautostatechange", changed);
  }, []);
  return { ref, skipped };
}
