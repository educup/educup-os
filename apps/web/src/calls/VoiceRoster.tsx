import { useChannelCall } from "@agenteschat/client";
import { callIdentity } from "@agenteschat/client/lib/call-card";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useCallState, useCalls } from "./CallProvider";
import { useCallName } from "./CallTile";

/** One of them. It hears only whether this one speaks: that changes a few times a second in a call. */
const RosterRow = memo(function RosterRow({
  channelId,
  kind,
  id,
  joining,
}: {
  channelId: string;
  kind: "person" | "agent";
  id: string;
  joining: boolean;
}) {
  const identity = callIdentity(kind, id);
  const speaking = useCallState((s) => {
    const live = s.channelId === channelId ? s.members.find((m) => m.identity === identity) : undefined;
    return live?.speaking || live?.activity === "speaking";
  });
  const name = useCallName()(kind, id);
  return (
    <li className="voice-roster__row ac-iconline" data-joining={joining || undefined}>
      <span className="voice-roster__face">
        <ActorAvatar actor={{ type: kind, id }} name={name} size="xs" speaking={speaking} />
      </span>
      <span className="voice-roster__name">{name}</span>
    </li>
  );
});

/** Under a voice channel in the sidebar: who is in its call now, the one speaking marked (when this tab is in it). */
export function VoiceRoster({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const calls = useCalls();
  const call = useChannelCall(org.id, channelId, Boolean(calls?.available));
  if (!calls?.available || !call) return null;
  const inCall = call.participants.filter((p) => p.state === "in" || p.state === "joining");
  if (inCall.length === 0) return null;
  return (
    <ul className="voice-roster" aria-label={t("call.people", { count: inCall.length })}>
      {inCall.map((p) => (
        <RosterRow
          key={`${p.kind}:${p.id}`}
          channelId={channelId}
          kind={p.kind}
          id={p.id}
          joining={p.state === "joining"}
        />
      ))}
    </ul>
  );
}
