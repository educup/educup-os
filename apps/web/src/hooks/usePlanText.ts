import { planMeterText } from "@agenteschat/client/lib/plan-usage";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useNow } from "@/hooks/useNow";

/**
 * What a plan's meter says and the time it is said at, every minute: a window that renewed, "read 5 min ago". Whoever
 * reads a plan's limits (`planLine`, `accountShares`) gives them this `now`.
 */
export function usePlanText() {
  const { t, i18n } = useTranslation();
  const { language } = i18n;
  const now = useNow(60_000);
  const text = useMemo(() => planMeterText(t, language, new Date(now)), [t, language, now]);
  return { text, now };
}
