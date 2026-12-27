import { useChannels, useDms, useRecents } from "@agenteschat/client";
import { recentDid, recentWhere, toldPlaces, wereAt, wereAtText, withTold } from "@agenteschat/client/lib/recents";
import { getLastNotificationResponse } from "expo-notifications";
import { useFocusEffect, usePathname } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking } from "react-native";
import { afterLaunch } from "@/lib/after-launch";
import { readValue, readValueSync, STORED, writeValue, writeValueSync } from "@/lib/storage";
import { useOrg } from "@/providers/org";
import { useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useOpenRecent } from "../chats/RecentPlaceRow";
import { chatOfHref, useChatOpener } from "../chats/split";
import { isComing, markCame, markComing, useLaunched } from "../launch/launched";
import { landsOnRoot, stillHref } from "../links/landing";
import { recentHref } from "../links/logic";
import { holdForStart, initialPage, sectionAt } from "../workspace/layout";
import { usePreferences } from "../workspace/preferences";
import { inConversation, startHref, withPlace } from "./logic";

/** This conversation is where "Onde você parou" opens the next time the app starts (ADR 0108). */
export function useRememberPlace(href: string) {
  const { orgId } = useOrg();
  useFocusEffect(
    useCallback(() => {
      void readValue(STORED.lastPlace).then((raw) => writeValue(STORED.lastPlace, withPlace(raw, orgId, href)));
    }, [orgId, href]),
  );
}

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

let started = false;
/** The longest the opening waits for the lists that say where to start (ms). */
const COMES_MS = 1000;

/**
 * When the app starts on Conversas (`focused`), what the person chose opens over it, back to Conversas. It is there in
 * place, without the push's slide (`stillHref`), and under the opening, which lifts off it (`markComing`); lists that
 * are late open it once the opening left. Never over a screen a notification or a link opened. "Onde você parou" is the
 * newest place on any device (`GET …/recents`); opened elsewhere, "Você estava em…" says where that was, once per visit
 * on this phone.
 */
export function useOpenConversation(focused: boolean) {
  const { org, orgId } = useOrg();
  const launched = useLaunched();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  // An explicit device destination takes precedence over the workspace preference.
  const { start } = usePreferences();
  const choice = start === "chats" && !readValueSync(STORED.mobileLayout) ? org?.start : null;
  const { t } = useTranslation();
  const toast = useToast();
  const recents = useRecents(orgId, !started && Boolean(choice) && choice?.page !== "home");
  const { open } = useOpenRecent();
  // Beside the list on a large screen (ADR 0212) a conversation opens in the split's pane, not over the split.
  const opener = useChatOpener();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as Conversas is first drawn under the opening
  useLayoutEffect(() => {
    if (started || !focused || !choice || choice.page === "home") return;
    markComing("start");
    const late = setTimeout(() => markCame("start"), COMES_MS);
    return () => {
      clearTimeout(late);
      markCame("start");
    };
  }, []);
  useEffect(() => {
    if (started || !(launched || isComing("start"))) return;
    if (!focused || !choice || choice.page === "home") {
      started = true;
      return;
    }
    // An older server, or one that can't answer: the list is left out, never waited on.
    if (!channels.data || !dms.data || recents.isLoading) return;
    started = true;
    const mine = inConversation(channels.data, dms.data);
    const places = recents.data;
    const newest = places?.[0] ? recentHref(places[0]) : null;
    void Promise.all([readValue(STORED.lastPlace), readValue(STORED.toldPlaces)]).then(([raw, toldRaw]) => {
      const href = startHref(choice, raw, orgId, mine, newest);
      const chat = href && opener ? chatOfHref(href) : null;
      if (opener && chat) opener.open(chat);
      else if (href) router.push(stillHref(href) as never);
      // Once the router has it on the stack.
      setTimeout(() => markCame("start"), 0);
      if (!href) return;
      const told = toldPlaces(toldRaw);
      const p = wereAt(places, (p) => recentHref(p) === href, told);
      if (!p) return;
      void writeValue(STORED.toldPlaces, withTold(told, p));
      afterLaunch(() =>
        toast({
          title: wereAtText(t, p),
          subtitle: `${recentWhere(t, p)} · ${recentDid(t, p)}`,
          icon: "clock",
          action: { label: t("recents.open"), onPress: () => open(p) },
        }),
      );
    });
  }, [
    launched,
    focused,
    choice,
    channels.data,
    dms.data,
    recents.isLoading,
    recents.data,
    orgId,
    opener,
    t,
    toast,
    open,
  ]);
}
