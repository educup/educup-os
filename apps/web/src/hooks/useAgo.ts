import { relativeTime } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/useNow";

/** "2 min ago", moving on by itself: for a row that draws only when what it shows changes. */
export function useAgo(iso: string): string {
  const { t, i18n } = useTranslation();
  const at = (now: number) => relativeTime(t, i18n.language, iso, new Date(now));
  return at(useNow(60_000, at));
}
