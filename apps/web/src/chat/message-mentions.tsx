import type { Message } from "@agenteschat/client";
import { mentionChipIsReader } from "@agenteschat/client/lib/directory";
import { everyoneWord, isEveryoneMention } from "@agenteschat/client/lib/everyone";
import { Mention } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { Fragment } from "react";
import { ProfileTrigger } from "@/components/ProfileCard";
import type { useDirectory } from "@/hooks/useDirectory";

export function messageMentions(
  m: Message,
  dir: ReturnType<typeof useDirectory>,
  readerId: string,
  locale: string,
  t: TFunction,
) {
  const mentions = dir.mentionsOf(m);
  return (handle: string, key: string) => {
    // The mention of everyone: the reader's own word, marked as a mention of them.
    if (isEveryoneMention(m.meta, handle))
      return (
        <Mention key={key} className="ac-mention--me">
          @{everyoneWord(locale)}
        </Mention>
      );
    // Token by token, by what the message stored (`mentionHit`): its agent by id (a personal agent named in its
    // writer's namespace, or one archived since), else the shared namespace's, else a person (ADR 0283 §3, §4).
    const hit = dir.mentionHit(handle, m);
    const a = hit?.agent;
    const p = hit?.person;
    if (!a && !p) return `@${handle}`;
    // Styled as the reader's own only when the message stored them (`mentionChipIsReader`); @todos is above.
    const isMe = mentionChipIsReader(p, m, readerId);
    const shown = (a ? dir.agentLabel(a) : p?.name) ?? handle;
    const chip = (
      <Mention tone={mentions.tone(handle)} className={isMe ? "ac-mention--me" : undefined}>
        @{shown}
      </Mention>
    );
    // An agent no longer in the team: its name, nothing to open.
    if (a && !hit.live) return <Fragment key={key}>{chip}</Fragment>;
    const actor = a ? { type: "agent" as const, id: a.id } : { type: "person" as const, id: p?.userId ?? "" };
    return (
      <ProfileTrigger
        key={key}
        actor={actor}
        label={t("profile.of", { name: shown })}
        className="profile-trigger--mention"
      >
        {chip}
      </ProfileTrigger>
    );
  };
}
