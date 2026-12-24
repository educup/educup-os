import { createContext, useContext, useSyncExternalStore } from "react";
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
 * A surface drawn dark or light whatever the page's theme (a widget's ground, ADR 0346): what is drawn on it picks its
 * colors for it. Null: the page's theme.
 */
export const DarkSurface = createContext<boolean | null>(null);

/**
 * The page's theme as drawn (`data-theme` on <html>), for drawings that pick colors in script: the chat's charts,
 * widgets and their dither tiles. Inside a `DarkSurface`, that surface's.
 */
export function useDarkTheme(): boolean {
  const surface = useContext(DarkSurface);
  const page = useSyncExternalStore(
    subscribeTheme,
    () => document.documentElement.dataset.theme === "dark",
    () => false,
  );
  return surface ?? page;
}
