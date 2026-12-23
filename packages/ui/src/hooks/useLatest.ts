import { type RefObject, useInsertionEffect, useRef } from "react";

/**
 * The value of the last draw, for what runs outside one (a frame, an event, an observer): never read while rendering.
 * Written as the draw commits, before any other effect: React Compiler leaves out, in silence, a component that writes a
 * ref while it renders, and all of it then draws again every time.
 */
export function useLatest<T>(value: T): RefObject<T> {
  const latest = useRef(value);
  useInsertionEffect(() => {
    latest.current = value;
  });
  return latest;
}
