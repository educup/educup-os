import type { TFunction } from "i18next";
import { runOutcome } from "../lib/routine-view";
import type { WidgetLastRun } from "./types";

/**
 * What became of a widget's latest slot when nothing on the card shows it (`Widget.lastRun`), in the routines' own words:
 * "Queued", "Skipped: the previous one was still running", "Gave way to the next run".
 */
export function widgetLastRunText(t: TFunction, last: WidgetLastRun): string {
  const words = runOutcome({ status: last.status, code: last.code, approvalId: null });
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const said = say(words.key, words.values);
  return said === words.key && words.fallback ? say(words.fallback) : said;
}
