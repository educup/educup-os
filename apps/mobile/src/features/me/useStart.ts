import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { afterLaunch } from "@/lib/after-launch";
import { readValue, STORED, writeValue } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";

import { stillHref } from "../links/landing";
import { withPlace } from "./logic";

/** This conversation is where "Onde você parou" opens the next time the app starts (ADR 0108). */
export function useRememberPlace(href: string) {
  const { orgId } = useOrg();
  useFocusEffect(
    useCallback(() => {
      void readValue(STORED.lastPlace).then((raw) => writeValue(STORED.lastPlace, withPlace(raw, orgId, href)));
    }, [orgId, href]),
  );
}

import { getLastNotificationResponse } from "expo-notifications";
import { usePathname } from "expo-router";
import { Linking } from "react-native";
import { readValueSync, writeValueSync } from "@/lib/storage";
import { landsOnRoot } from "../links/landing";
import { holdForStart, initialPage, sectionAt } from "../workspace/layout";
import { usePreferences } from "../workspace/preferences";

/** The longest the opening waits for the lists that say where to start (ms). */
const COMES_MS = 1000;

const last = readValueSync(STORED.lastPage);
export function useLastPage() {
  const path = usePathname();
  useEffect(() => {
    if (sectionAt(path)) writeValueSync(STORED.lastPage, path);
  }, [path]);
}
/** Resolve the first route under the launch cover. A new path always wins over a pending lookup. */
export function useOpenStart(ready: boolean, eligible: boolean, path: string) {
  const { start } = usePreferences();
  // Push delivery consumes and clears this response as soon as the workspace is ready.
  const [fromPush] = useState(() => {
    try {
      return Boolean(getLastNotificationResponse());
    } catch {
      return false;
    }
  });
  const [done, setDone] = useState(false);
  const hold = holdForStart(start, last, path, eligible, fromPush, done);
  useEffect(() => {
    if (!ready || done) return;
    if (!hold) {
      setDone(true);
      return;
    }
    let alive = true;
    // Never strand the user on the splash if a native intent or navigation fails.
    const finish = () => {
      if (alive) setDone(true);
      alive = false;
    };
    const timeout = setTimeout(finish, 1500);
    const open = async () => {
      const url = await Linking.getInitialURL();
      if (!alive) return;
      const pending = getLastNotificationResponse();
      const route = initialPage(start, last, path, Boolean(pending || url));
      if (!route) return finish();
      // Keep the cover until usePathname observes navigation, not merely until we dispatch it.
      if (landsOnRoot(route)) router.navigate(route);
      else router.push(stillHref(route) as never);
    };
    void open().catch(finish);
    return () => {
      alive = false;
      clearTimeout(timeout);
    };
  }, [ready, done, hold, path, start]);
  return !hold;
}
