import type { ChatPrefs } from "./chat-look";
export type Availability = NonNullable<ChatPrefs["availability"]>;
export const defaultAvailability: Availability = { scope: "mine", ids: [], down: "alert", back: "inbox" };
export const scopes = ["mine", "all", "selected", "none"] as const;
export const modes = ["off", "inbox", "alert"] as const;
export const defaultOptions = ["in:60", "tomorrow:09:00", "1:09:00"];
/** Durations are elapsed minutes. Calendar choices use the device's local clock, including DST. */
export function reminderDate(option: string, now = new Date()) {
  const [day, h, m] = option.split(":");
  if (day === "in") return new Date(now.getTime() + Number(h) * 60000);
  const date = new Date(now);
  const offset = day === "today" ? 0 : day === "tomorrow" ? 1 : (Number(day) - now.getDay() + 7) % 7 || 7;
  date.setDate(now.getDate() + offset);
  date.setHours(Number(h), Number(m), 0, 0);
  return date;
}
export function upcoming(options = defaultOptions, now = new Date()) {
  const seen = new Set<number>();
  return options
    .map((option) => ({ option, date: reminderDate(option, now) }))
    .filter(({ date }) => {
      if (!(date > now) || seen.has(+date)) return false;
      seen.add(+date);
      return true;
    })
    .sort((a, b) => +a.date - +b.date);
}
