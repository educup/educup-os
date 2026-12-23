import { useCallback, useLayoutEffect, useRef } from "react";

/** Keep memoized rows independent of selection and draft updates, but act on the latest committed list. */
export function useRowAction<T extends unknown[], R = void>(action: (...args: T) => R) {
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  }, [action]);
  return useCallback((...args: T) => current.current(...args), []);
}
