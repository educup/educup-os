import { useAuthConfig } from "@agenteschat/client";
import { supportLineOf } from "@agenteschat/client/lib/errors";
import type { IconName } from "@agenteschat/ui";
import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useHelpActions } from "./help-actions";
import { useSupportChat } from "./SupportChat";

export interface HelpItem {
  key: "contact" | "center" | "feedback" | "news";
  icon: IconName;
  label: string;
  /** Opens a page of the public site in a new tab. */
  external?: boolean;
  /** Set apart from the ways to reach us by a line. */
  apart?: boolean;
  run: () => void;
}

/**
 * Help's items, in Go to's Help group (this fork's sidebar has no Help menu), doing what the desktop app's Help menu does
 * (`useHelpActions`): Contact us where there is a way to reach someone (the support chat, else the server's support
 * email or who runs it), the docs, Send feedback where the server takes it, then what changed lately.
 */
export function useHelpItems(): HelpItem[] {
  const { t } = useTranslation();
  const config = useAuthConfig().data;
  const chat = Boolean(useSupportChat().chat);
  const actions = useHelpActions();
  // The same list while nothing it shows changes: Go to builds its items from it.
  const act = useRef(actions);
  act.current = actions;
  const reachable = chat || supportLineOf(config) !== null;
  const feedback = config?.feedback === true;
  return useMemo(() => {
    const items: HelpItem[] = [];
    if (reachable)
      items.push({ key: "contact", icon: "comment", label: t("supportChat.open"), run: () => act.current.contactUs() });
    items.push({
      key: "center",
      icon: "book",
      label: t("help.center"),
      external: true,
      run: () => act.current.helpCenter(),
    });
    if (feedback)
      items.push({
        key: "feedback",
        icon: "message",
        label: t("feedback.open"),
        run: () => act.current.sendFeedback(),
      });
    items.push({
      key: "news",
      icon: "sparkle",
      label: t("help.whatsNew"),
      external: true,
      apart: true,
      run: () => act.current.whatsNew(),
    });
    return items;
  }, [reachable, feedback, t]);
}
