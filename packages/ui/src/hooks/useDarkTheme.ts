import { useSyncExternalStore } from "react";
import { onThemeChange } from "../theme";

const themes = new WeakMap<Document, { listeners: Set<() => void>; stop: () => void }>();
const subscribeTheme = (onChange: () => void) => {
  const doc = document;
  let theme = themes.get(doc);
  if (!theme) {
    const listeners = new Set<() => void>();
    const stop = onThemeChange(() => {
      for (const notify of listeners) notify();
    });
    theme = { listeners, stop };
    themes.set(doc, theme);
  }
  const { listeners, stop } = theme;
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (!listeners.size) {
      stop();
      themes.delete(doc);
    }
  };
};

/**
 * The page's theme as drawn (`data-theme` on <html>), for drawings that pick colors in script: the chat's charts,
 * widgets and their dither tiles.
 */
export function useDarkTheme(): boolean {
  return useSyncExternalStore(
    subscribeTheme,
    () => document.documentElement.dataset.theme === "dark",
    () => false,
  );
}
