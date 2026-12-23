import { dayLabel, listTime, relativeTime, timeLeft, toYmd, whenAt } from "@agenteschat/client/lib/format";
import type { TFunction } from "i18next";
import { useInsertionEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/useNow";

/** Says when a moment was, as of now. */
export type SaysWhen = (iso: string) => string;
/** What is said of a moment, or of something that has one (an app and when it was last used). */
type Words<Of, Said> = (t: TFunction, locale: string, of: Of, now: Date) => Said;

/**
 * Words that depend on the time now, moving on by themselves. Said with the time left out (`relativeTime(t, locale,
 * iso)`), they stay for good as they were first drawn: the build keeps the answer of a call for as long as what it is
 * given is the same (React Compiler), however often the component draws. What this answers is another function once any
 * of the moments it was asked about reads otherwise, and whoever holds it draws then alone. A yes or no and a number
 * that depend on the time (expired, the days left) go the same way.
 */
export function useTimeWords<Of = string, Said extends string | number | boolean | null = string>(
  words: Words<Of, Said>,
): (of: Of) => Said {
  const { t, i18n } = useTranslation();
  const said = useRef<(time: number) => string>(() => "");
  const now = useNow(60_000, (time) => said.current(time));
  // `now` moves on once a word does, and they are all said anew.
  const [say, all] = useMemo(() => {
    const asked = new Set<Of>();
    const at = (of: Of, time: number) => words(t, i18n.language, of, new Date(time));
    const ask = (of: Of) => {
      asked.add(of);
      // The time as it is asked: `now` may be from long ago, when nothing asked about before reads otherwise since.
      // Named here, not only among what this depends on: the compiler leaves out what isn't used.
      return at(of, Math.max(now, Date.now()));
    };
    return [ask, (time: number) => [...asked].map((of) => at(of, time)).join()] as const;
  }, [words, t, i18n.language, now]);
  useInsertionEffect(() => {
    said.current = all;
  });
  return say;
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
