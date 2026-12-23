import { useInsertionEffect, useRef, useState } from "react";

/**
 * Functions a list hands to its rows, as one object that stays the same for the list's whole life: calling one runs the
 * latest render's. A memoized row given it draws again only for its own data, never because the list drew. For what
 * runs on an event, not while drawing. The names are the first render's.
 */
export function useSteady<T extends { [K in keyof T]: (...args: never[]) => unknown }>(acts: T): T {
  const latest = useRef(acts);
  useInsertionEffect(() => {
    latest.current = acts;
  });
  const [steady] = useState(() => {
    const of =
      (name: keyof T) =>
      (...args: never[]) =>
        latest.current[name](...args);
    return Object.fromEntries(Object.keys(acts).map((name) => [name, of(name as keyof T)])) as T;
  });
  return steady;
}
