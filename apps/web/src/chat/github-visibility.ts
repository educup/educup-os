import { useCallback, useState } from "react";

const targets = new Map<Element, (near: boolean) => void>();
let observer: IntersectionObserver | undefined;

/** Observe the message's card group, even while its GitHub links have no preview yet. */
export function useGithubVisibility() {
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const ref = useCallback((node: HTMLElement | null) => {
    if (!node || typeof IntersectionObserver === "undefined") return;
    observer ??= new IntersectionObserver(
      (entries, source) => {
        if (source !== observer) return;
        for (const entry of entries) targets.get(entry.target)?.(entry.isIntersecting);
      },
      { rootMargin: "500px" },
    );
    targets.set(node, setNear);
    observer.observe(node);
    return () => {
      targets.delete(node);
      observer?.unobserve(node);
      if (!targets.size) {
        observer?.disconnect();
        observer = undefined;
      }
    };
  }, []);
  return { near, ref };
}
