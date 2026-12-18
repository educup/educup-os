/** How long the floating date stays once scrolling stops. */
export const DATE_PILL_IDLE_MS = 1200;

/**
 * The day of what is at the top of a scrolled list: the last day divider (`[data-day]`) at or above the list's top
 * edge. Null above the first one, where the conversation starts with its greeting and cards, which have no day (a date
 * there would float over them), and with none.
 */
export function dayAtTop(list: HTMLElement): string | null {
  // DayDivider rows stay in visual order. The live collection follows prepends and trims
  // without matching nested calendar cells or querying the entire log on each frame.
  const days = list.getElementsByClassName("ac-divider");
  let low = 0;
  let high = days.length;
  if (!high) return null;
  const edge = list.getBoundingClientRect().top + 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const row = days.item(mid);
    if (row && row.getBoundingClientRect().top <= edge) low = mid + 1;
    else high = mid;
  }
  return low ? (days.item(low - 1)?.getAttribute("data-day") ?? null) : null;
}
