import { memo, useLayoutEffect, useState } from "react";
import { useAttentionCount, useUnreadConversations } from "@/features/shared/queries";
import { AppTabs } from "@/features/tabs/AppTabs";
import { useHasWorkAlong } from "@/features/work-along/WorkAlong";

/**
 * What the bar shows besides its places: Conversas' unread conversations, what waits on you in Caixa, and whether a work
 * line goes along. Threads with something new count on their row in the menu.
 */
interface BarNow {
  chats: number;
  waiting: number;
  along: boolean;
}

const QUIET: BarNow = { chats: 0, waiting: 0, along: false };

/**
 * Reads what the bar shows, in a leaf of its own that draws nothing. The lists behind it (conversations, runs) refresh
 * at every message and step: each refresh redraws this leaf alone, and the bar only when a count or the line itself
 * changes. Handed over before the frame is shown, so a mark never comes in a frame late.
 */
const BarSources = memo(function BarSources({ onChange }: { onChange: (now: BarNow) => void }) {
  const chats = useUnreadConversations();
  const waiting = useAttentionCount() ?? 0;
  const along = useHasWorkAlong();
  useLayoutEffect(() => onChange({ chats, waiting, along }), [onChange, chats, waiting, along]);
  return null;
});

/** The phone bar and the native wide bar share the same saved workspace order, visibility and badges.
 * Search has its own field on the phone. Drive and search links push over the current tab. */
export default function TabsLayout() {
  const [now, setNow] = useState(QUIET);
  return (
    <>
      <BarSources onChange={setNow} />
      <AppTabs {...now} />
    </>
  );
}
