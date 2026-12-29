export const shortcuts = [
  ["reply", "R"],
  ["note", "N"],
  ["macros", "#"],
  ["assistant", "Ctrl /"],
  ["draft", "Ctrl J"],
  ["search", "Ctrl P"],
  ["close", "Ctrl Shift Y"],
  ["snooze", "Z"],
  ["commands", "Ctrl Shift K"],
  ["help", "?"],
] as const;

export const allShortcuts = [["previousConversation", "K"], ["nextConversation", "J"], ...shortcuts] as const;
type Binding = (typeof allShortcuts)[number];
type Overrides = Record<string, string>;

// Keep app/browser accelerators reserved. Only the built-in combinations can
// use modifiers. An explicitly reassigned key wins over a stale default.
export function binding([name, fallback]: Binding, overrides?: Overrides) {
  return overrides?.[name] ?? (overrides && Object.values(overrides).includes(fallback) ? "" : fallback);
}

export function commandFor(event: KeyboardEvent, overrides?: Overrides) {
  const modifier = event.ctrlKey || event.metaKey;
  const code = (modifier ? (event.shiftKey ? "Ctrl Shift " : "Ctrl ") : "") + event.key.toUpperCase();
  return allShortcuts.find((entry) => binding(entry, overrides) === code && code)?.[0];
}
