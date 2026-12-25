import type { Message, PersonLimitCard } from "@agenteschat/client";
import { keys, useApi } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatShortDate } from "@agenteschat/client/lib/format";
import { EventPillAction } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { RequestDone, RequestOpen } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";

/* The card a person's limit asks an admin with, in a conversation. The usage pages it belongs with stay in `PeopleUsage`. */

/**
 * The waiting pill an agent posts in place of an answer when the person behind its run is at their monthly limit: for
 * that person, "Ask for more" (primary) and "See my usage", when it renews under it; anyone else reads who reached it,
 * quiet. A raise turns it into a decided pill; a refusal says so under it.
 */
export function PersonLimitCardView({ card }: { message: Message; card: PersonLimitCard }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [asked, setAsked] = useState(false);
  const [pending, setPending] = useState(false);
  const mine = card.userId === me.user.id;
  const date = formatShortDate(i18n.language, card.renewsAt);
  const by = card.byUserId ? (dir.memberById.get(card.byUserId)?.name ?? t("channel.unknownPerson")) : "";
  const who = card.userId ? (dir.memberById.get(card.userId)?.name ?? t("channel.unknownPerson")) : "";
  const ask = async () => {
    setPending(true);
    try {
      await api.orgs.requestMoreUsage(org.id);
      setAsked(true);
      void qc.invalidateQueries({ queryKey: keys.personUsage(org.id, me.user.id) });
    } catch (error) {
      toast.show(errorText(t, error), "error");
    } finally {
      setPending(false);
    }
  };
  if (card.state === "raised") {
    const text = mine ? t("peopleUsage.card.raised", { name: by }) : t("peopleUsage.card.raisedOther", { name: by });
    return (
      <RequestDone done label={text}>
        {text}
      </RequestDone>
    );
  }
  const title = mine ? t("peopleUsage.card.title") : t("peopleUsage.card.other", { name: who });
  return (
    <RequestOpen
      mine={mine && card.state !== "refused"}
      icon="pause"
      label={title}
      action={
        mine ? (
          <>
            {card.state !== "refused" && (
              <EventPillAction primary disabled={pending || asked} onClick={ask}>
                {asked ? t("peopleUsage.card.asked") : t("peopleUsage.card.ask")}
              </EventPillAction>
            )}
            {/* A link (it opens in a new tab too), drawn as the pill's action. */}
            <EventPillAction asChild>
              <Link
                to="/org/$orgId/settings/$section"
                params={{ orgId: org.id, section: "usage" }}
                search={{ tab: "people" }}
              >
                {t("peopleUsage.card.see")}
              </Link>
            </EventPillAction>
          </>
        ) : undefined
      }
      below={
        mine ? (
          <span>
            {card.state === "refused"
              ? t("peopleUsage.card.refused", { name: by, date })
              : t("peopleUsage.card.text", { date })}
          </span>
        ) : undefined
      }
    >
      {title}
    </RequestOpen>
  );
}
