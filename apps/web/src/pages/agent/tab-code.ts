import type { AgentTab } from "@/lib/agent-edit";
import { lazyDialog } from "@/lib/lazy-dialog";

/*
 * Each tab of an agent's page with its own code: the page opens with the tab in its address alone, asked for by its
 * route beside the page's own (`preloadAgentTab`), and the others follow once it is up (`preloadAgentTabs`).
 */

export const AccessTab = lazyDialog(() => import("./AccessTab").then((m) => m.AccessTab));
export const ActivityTab = lazyDialog(() => import("./ActivityTab").then((m) => m.ActivityTab));
export const AdvancedTab = lazyDialog(() => import("./AdvancedTab").then((m) => m.AdvancedTab));
export const FilesTab = lazyDialog(() => import("./FilesTab").then((m) => m.FilesTab));
export const InstructionsTab = lazyDialog(() => import("./InstructionsTab").then((m) => m.InstructionsTab));
export const MemoryTab = lazyDialog(() => import("./MemoryTab").then((m) => m.MemoryTab));
export const OverviewTab = lazyDialog(() => import("./OverviewTab").then((m) => m.OverviewTab));
export const SettingsTab = lazyDialog(() => import("./SettingsTab").then((m) => m.SettingsTab));
export const SkillsTab = lazyDialog(() => import("./SkillsTab").then((m) => m.SkillsTab));
export const UsageTab = lazyDialog(() => import("./UsageTab").then((m) => m.UsageTab));
/** What an agent uses and an external one's activity (ADR 0281): under Access, Tools and Activity. */
export const Hub = lazyDialog(() => import("@/components/agent-hub/Tools").then((m) => m.Hub));
/** An external agent's connection, on its overview and its settings. */
export const ExternalAgentsSection = lazyDialog(() =>
  import("@/components/ExternalAgents").then((m) => m.ExternalAgentsSection),
);

const CODE: Record<AgentTab, { load: () => Promise<unknown> }[]> = {
  overview: [OverviewTab],
  instructions: [InstructionsTab],
  access: [AccessTab, Hub],
  email: [],
  tools: [Hub],
  skills: [SkillsTab],
  memory: [MemoryTab],
  files: [FilesTab],
  usage: [UsageTab],
  activity: [ActivityTab, Hub],
  settings: [SettingsTab],
  advanced: [AdvancedTab],
};

/** Asks for a tab's code ahead of its page. A failure is nobody's news: the page asks again and says it. */
export const preloadAgentTab = (tab: AgentTab, external = false) =>
  Promise.allSettled((external ? [...CODE[tab], ExternalAgentsSection] : CODE[tab]).map((part) => part.load()));

/** How long after the page is up the other tabs' code is asked for: its own lists come first. */
const AFTER_MS = 1500;
let following = false;
/**
 * Asks for every tab's code, once, soon after an agent's page first opens. Leaving the page doesn't call it off: the
 * next tab opened, from a link too, would wait for its code.
 */
export function preloadAgentTabs() {
  if (following || import.meta.env.MODE === "test") return;
  following = true;
  setTimeout(() => {
    for (const tab of Object.keys(CODE) as AgentTab[]) void preloadAgentTab(tab);
  }, AFTER_MS);
}
