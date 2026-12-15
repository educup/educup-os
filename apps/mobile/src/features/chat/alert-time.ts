import { relativeTime } from "@agenteschat/client/lib/format";
import type { TFunction } from "i18next";

/** Hermes lacks Intl.RelativeTimeFormat. Use the shared mobile formatter and tolerate legacy timestamps. */
export function alertTime(t: TFunction, locale: string, iso: string, now = new Date()) {
  return Number.isFinite(Date.parse(iso)) ? relativeTime(t, locale, iso, now) : "";
}
