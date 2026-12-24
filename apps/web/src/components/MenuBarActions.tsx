import { useNotificationCount } from "@agenteschat/client";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { NEW_AGENT_EVENT } from "@/components/new-agent/events";
import { thisMac } from "@/lib/desktop";
import { useDesktopLocale, useDesktopOrgs } from "./DesktopMenus";
import { useHelpActions } from "./help-actions";
import { useNavDrawer } from "./NavDrawer";
import { useOrg } from "./org-context";
import { openPalette } from "./palette";
import { NEW_CHANNEL_EVENT, toggleSidebar } from "./sidebar-state";

/** The site's own keys for menu bar items: when both fire, the menu's echo is dropped. */
const OWN_KEYS: Record<string, string> = { k: "search", "[": "back", "]": "forward" };
const ECHO_MS = 400;

/**
 * The Mac's menu bar choices that are the site's (menus.rs `SITE_ACTIONS`): the app calls
 * `window.__agentesMenu(action)`. Mounted in the workspace, where they make sense. Apart from `DesktopMenus.tsx`, which
 * every page loads: Help's ways out bring the support chat with them.
 */
export function MenuBarActions({ orgId }: { orgId: string }) {
  const router = useRouter();
  // A window narrow enough for the drawer: View → sidebar opens and closes it, as the title bar's button does.
  const navDrawer = useNavDrawer();
  const drawer = useRef(navDrawer);
  drawer.current = navDrawer;
  const helpActions = useHelpActions();
  const help = useRef(helpActions);
  help.current = helpActions;
  useEffect(() => {
    const keyed = new Map<string, number>();
    const onKey = (e: KeyboardEvent) => {
      const action = e.metaKey ? OWN_KEYS[e.key.toLowerCase()] : undefined;
      if (action) keyed.set(action, performance.now());
    };
    const to = (path: string) => () => router.history.push(path);
    const org = `/org/${orgId}`;
    const actions: Record<string, () => void> = {
      newChannel: () => window.dispatchEvent(new Event(NEW_CHANNEL_EVENT)),
      // The new agent's dialog, over whatever is open (ADR 0164).
      newAgent: () => window.dispatchEvent(new Event(NEW_AGENT_EVENT)),
      search: openPalette,
      back: () => router.history.back(),
      forward: () => router.history.forward(),
      toggleSidebar: () => (drawer.current?.compact ? drawer.current.toggle() : toggleSidebar()),
      goHome: to(org),
      goWaiting: to(`${org}/notifications`),
      goTasks: to(`${org}/issues`),
      goWiki: to(`${org}/wiki`),
      goDrive: to(`${org}/drive`),
      orgSettings: to(`${org}/settings`),
      contactUs: () => help.current.contactUs(),
      helpCenter: () => help.current.helpCenter(),
      sendFeedback: () => help.current.sendFeedback(),
      whatsNew: () => help.current.whatsNew(),
    };
    const w = window as { __agentesMenu?: (action: string, arg?: string) => void };
    w.__agentesMenu = (action, arg) => {
      // Go → an organization (⌘⌥1–9).
      if (action === "org" && arg) return router.history.push(`/org/${encodeURIComponent(arg)}`);
      if (performance.now() - (keyed.get(action) ?? -Infinity) < ECHO_MS) return;
      actions[action]?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      delete w.__agentesMenu;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [router, orgId]);

  const { me } = useOrg();
  useDesktopOrgs(me.organizations);
  useDesktopLocale();

  // The Dock's badge: what waits on the person in this organization (a dot for unread only).
  const counts = useNotificationCount(orgId).data;
  const waiting = counts?.waiting ?? 0;
  const unread = counts?.unread ?? 0;
  useEffect(() => {
    void thisMac.badge(waiting, unread).catch(() => {});
  }, [waiting, unread]);
  useEffect(() => () => void thisMac.badge(0, 0).catch(() => {}), []);
  return null;
}
