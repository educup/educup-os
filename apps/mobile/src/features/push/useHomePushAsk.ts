import { usePathname } from "expo-router";
import { useEffect } from "react";
import { usePush } from "@/providers/push";
import { router } from "@/ui/navigation";
import { useRun } from "../arrival/flow";
import { arrivalPending } from "../arrival/marker";
import { useRevealed } from "../launch/launched";
import { useMeId, useOrgId } from "../shared/hooks";

/** A beat on the home before the sheet comes up over it. */
const AFTER_MS = 1500;

/**
 * Our notifications sheet (`PushAskSheet`), once, over the home: the app in view, the welcome over, and the system never
 * asked (ADR 0071, amendment of 2026-12-22). It used to wait for an agent at long work, so someone who only talks with
 * people was never asked and their phone stayed silent. Counted as it opens; put away, the home's card stays.
 */
export function useHomePushAsk() {
  const { offer, markOffered } = usePush();
  const revealed = useRevealed();
  const pathname = usePathname();
  const meId = useMeId();
  const orgId = useOrgId();
  const welcoming = useRun() !== null;
  const due = offer.answer && revealed && !welcoming && pathname === "/";
  useEffect(() => {
    if (!due || !meId || arrivalPending(meId, orgId)) return;
    const timer = setTimeout(() => {
      markOffered();
      router.push("/push-ask");
    }, AFTER_MS);
    return () => clearTimeout(timer);
  }, [due, meId, orgId, markOffered]);
}
