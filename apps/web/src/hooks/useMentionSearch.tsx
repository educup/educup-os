import type { ChannelMember } from "@agenteschat/client";
import { canTalk } from "@agenteschat/client/lib/audience";
import { everyoneSuggestion, isEveryoneWord } from "@agenteschat/client/lib/everyone";
import { nameOrder } from "@agenteschat/client/lib/order";
import { mentionReaches } from "@agenteschat/client/lib/right-hand";
import { Avatar, type ComposerSuggestion, Icon } from "@agenteschat/ui";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "./useDirectory";

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

const LIMIT = 8;
/** At most this many of the writer's own personal agents under the shared rows. */
const PERSONAL_LIMIT = 4;

/** Someone an @ may name, as a query looks for them; `shown` draws their row, only for the few that show. */
interface Row {
  insert: string;
  /** Folded: what the query may start, and all it is looked for in. */
  name: string;
  handle: string;
  hay: string;
  inChannel: boolean;
  shown: () => ComposerSuggestion;
}

/**
 * "@" suggestions: the channel's members first (people and agents), then the
 * rest of the workspace. Agents outside the channel say so (`note`).
 * Without `members` (an issue) or in a DM (no channel to be in), everyone is one list with no note.
 * `kind`: a channel's or a DM's (`mentionReaches`); between people only people are offered: an @mention reaches no
 * agent there (ADR 0137).
 * `everyone`: the person may mention everyone here (`offersEveryone`), so `@todos`, in their language, comes first.
 */
export function useMentionSearch(
  members?: ChannelMember[],
  kind: "channel" | "dm" | "people" = "channel",
  everyone = false,
) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const sections = Boolean(members) && kind === "channel";
  /** Everyone, by name, worked out at the first @ and kept: each letter then only looks through them. */
  const everyRow = useMemo(() => {
    let made: Row[] | undefined;
    return () => {
      if (made) return made;
      const inside = members && new Set(members.map((m) => `${m.type}:${m.id}`));
      const inChannel = (type: "person" | "agent", id: string) => !inside || inside.has(`${type}:${id}`);
      const rows: (Row & { label: string })[] = [
        // Agents that don't answer me aren't offered (the server would skip them anyway); my own personal agents
        // have their own group below.
        ...(kind === "people" ? [] : dir.agents)
          .filter((a) => canTalk(a) && a.scope !== "personal")
          .map((a) => {
            const here = inChannel("agent", a.id) || (kind !== "people" && mentionReaches(a, kind));
            const [name, handle] = [fold(a.name), fold(a.handle)];
            return {
              insert: a.handle,
              label: a.name,
              name,
              handle,
              hay: `${name} ${handle}`,
              inChannel: here,
              shown: () => ({
                key: `agent:${a.id}`,
                insert: a.handle,
                label: a.name,
                // Its face says it is an agent: the handle and its role, as the phone has them.
                description: [`@${a.handle}`, a.role || null].filter(Boolean).join(" · "),
                leading: <AgentAvatar agentId={a.id} size="sm" name={a.name} />,
                note: here || !sections ? undefined : t("mentions.notInChannel"),
              }),
            };
          }),
        ...dir.members
          .filter((m) => m.userId !== me.user.id)
          .map((m) => {
            const [name, handle] = [fold(m.name), fold(m.handle)];
            return {
              insert: m.handle,
              label: m.name,
              name,
              handle,
              hay: `${name} ${handle} ${fold(m.email)}`,
              inChannel: inChannel("person", m.userId),
              shown: () => ({
                key: `person:${m.userId}`,
                insert: m.handle,
                label: m.name,
                description: `@${m.handle}`,
                leading: <Avatar kind="person" size="sm" name={m.name} imageUrl={m.image} />,
              }),
            };
          }),
      ];
      const byName = nameOrder();
      made = rows.sort((a, b) => byName(a.label, b.label));
      return made;
    };
  }, [dir, members, kind, sections, me.user.id, t]);
  return useCallback(
    (query: string): ComposerSuggestion[] => {
      const q = fold(query);
      const here = t("mentions.inChannel");
      const rest = t("mentions.inWorkspace");
      const exactAlias = isEveryoneWord(q);
      const exact = (row: Row) => Number(exactAlias && row.insert === q);
      const rank = (row: Row) => (row.name.startsWith(q) || row.handle.startsWith(q) ? 0 : 1);
      // By name already: what sorts here is who goes first among them.
      const sorted = everyRow()
        .filter((row) => !q || row.hay.includes(q))
        .sort((a, b) => exact(b) - exact(a) || Number(b.inChannel) - Number(a.inChannel) || rank(a) - rank(b));
      const listed = sorted
        .slice(0, LIMIT)
        .map((row) => ({ ...row.shown(), group: sections ? (row.inChannel ? here : rest) : undefined }));
      // "Seus agentes" (ADR 0283 §4): the writer's own personal agents, under the shared ones, in any conversation
      // they read (no "not in channel"); never anyone else's.
      const yours = dir.ownAgents
        .filter((a) => !q || `${fold(a.name)} ${fold(a.handle)}`.includes(q))
        .slice(0, PERSONAL_LIMIT)
        .map(
          (a): ComposerSuggestion => ({
            key: `agent:${a.id}`,
            insert: a.handle,
            label: a.name,
            description: `@${a.handle}`,
            leading: <AgentAvatar agentId={a.id} size="sm" name={a.name} />,
            group: t("personalAgents.yours"),
          }),
        );
      const isHeld = (handle: string) => dir.memberByHandle.has(handle) || dir.agentByHandle.has(handle);
      const word = everyone ? everyoneSuggestion(query, i18n.language, isHeld) : null;
      if (!word) return [...listed, ...yours];
      const everyoneRow: ComposerSuggestion = {
        key: "everyone",
        insert: word,
        label: `@${word}`,
        description: t("mentions.everyone"),
        leading: <Icon name="members" size={16} />,
        group: sections ? here : undefined,
      };
      return [everyoneRow, ...listed, ...yours];
    },
    [everyRow, dir, sections, t, everyone, i18n.language],
  );
}
