import { dayLabel, listTime, relativeTime, timeLeft, toYmd, whenAt } from "@agenteschat/client/lib/format";
import type { TFunction } from "i18next";
import { useCallback, useInsertionEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/useNow";

/** Says when a moment was, as of now. */
export type SaysWhen = (iso: string) => string;
/**
 * An answer that depends on the time, moving on by itself: whether a pause is over, a status that ends, a computer's
 * state. Asked with the time left out (`isPaused(m)`), it stays for good as it was first drawn: the build keeps the
 * answer of a call for as long as what it is given is the same (React Compiler), however often the component draws.
 * What this answers is another function once any of what it was asked about reads otherwise, and whoever holds it draws
 * then alone. `answer` is a function of its module, the same at every drawing.
 */
export function useTimed<Of, Said>(answer: (of: Of, now: number) => Said): (of: Of) => Said {
  const said = useRef<(time: number) => string>(() => "");
  const now = useNow(60_000, (time) => said.current(time));
  // `now` moves on once an answer does, and they are all asked anew.
  const [ask, all] = useMemo(() => {
    const asked = new Set<Of>();
    const one = (of: Of) => {
      asked.add(of);
      // The time as it is asked: `now` may be from long ago, when nothing asked about before reads otherwise since.
      // Named here, not only among what this depends on: the compiler leaves out what isn't used.
      return answer(of, Math.max(now, Date.now()));
    };
    return [one, (time: number) => JSON.stringify([...asked].map((of) => answer(of, time) ?? null))] as const;
  }, [answer, now]);
  useInsertionEffect(() => {
    said.current = all;
  });
  return ask;
}

/** What is said of a moment, or of something that has one (an app and when it was last used). */
type Words<Of, Said> = (t: TFunction, locale: string, of: Of, now: Date) => Said;

/** `useTimed` for words in the reader's language. */
export function useTimeWords<Of = string, Said = string>(words: Words<Of, Said>): (of: Of) => Said {
  const { t, i18n } = useTranslation();
  const { language } = i18n;
  return useTimed(useCallback((of: Of, now: number) => words(t, language, of, new Date(now)), [words, t, language]));
}

/** "now", "2 min ago", "yesterday", "Oct 12". */
export const useAgo = () => useTimeWords(relativeTime);

/** "today 10:44", "yesterday 18:02", "Oct 12". */
export const useWhenAt = () => useTimeWords(whenAt);

/** A day over what was said on it: "Today", "Yesterday", "Monday", "Oct 12". */
export const useDayLabel = () => useTimeWords(dayLabel);

/** When a conversation last moved: "10:44", "Yesterday", "Mon", "Oct 12". */
export const useListTime = () => useTimeWords(listTime);

const left = (t: TFunction, _locale: string, iso: string, now: Date) => timeLeft(t, iso, now);
/** The time left until a moment: "24 h", "5 days"; null once it is past. */
export const useTimeLeft = () => useTimeWords(left);

/** The day it is here (`YYYY-MM-DD`), the next one from midnight on. */
export function useToday(): string {
  const day = (at: number) => toYmd(new Date(at));
  return day(useNow(60_000, day));
}

/** Today, for words that change with the day alone ("10:44", then "Oct 12, 10:44"): the same date until midnight. */
export function useDay(): Date {
  const today = useToday();
  return useMemo(() => new Date(`${today}T12:00`), [today]);
}
