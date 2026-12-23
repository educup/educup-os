import { type ReactNode, useCallback, useState } from "react";
import { AgentPanel } from "@/components/AgentPanel";
import { AgentBrainPanelContext } from "@/components/agent-brain-panel-context";
import type { AgentPanelOpener } from "@/components/agent-panel-context";
import { OnMove } from "@/components/OnMove";
import type { AgentTab } from "@/lib/hub-tabs";

interface Shown {
  agentId: string;
  tab: AgentTab;
  item?: string;
  /** Each opening is a new panel, on the screen it asked for. */
  round: number;
}

/**
 * An agent's page in the panel a conversation opens it in, for pages without one (Home, the team, a dashboard): a no-AI
 * notice's "Who thinks" (`useAgentBrainOpener`) opens there, over the page, which stays where it was. Closed when the
 * page changes: the address doesn't hold it.
 */
export function AgentBrainPanelHost({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const open = useCallback<AgentPanelOpener>(
    (agentId, tab = "settings", item) =>
      setShown((s) => ({ agentId, tab, ...(item ? { item } : {}), round: (s?.round ?? 0) + 1 })),
    [],
  );
  const close = useCallback(() => setShown(null), []);
  return (
    <AgentBrainPanelContext.Provider value={open}>
      {children}
      {shown && <OnMove of="pathname" onMove={close} />}
      {shown && (
        <AgentPanel
          key={`${shown.agentId}:${shown.round}`}
          agentId={shown.agentId}
          tab={shown.tab}
          item={shown.item}
          onTab={(tab) => setShown((s) => (s ? { ...s, tab } : s))}
          onClose={close}
        />
      )}
    </AgentBrainPanelContext.Provider>
  );
}
