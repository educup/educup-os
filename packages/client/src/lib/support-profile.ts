import { hasRight } from "@agenteschat/ui/support-access";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { OpenCase, ReviewControl } from "./support-desk";
import type { Contact } from "./support-types";
import type { TextFor } from "./support-words";

type Source = { value: string; label: string; company?: string };
type Event = { id: string; at: number } & (
  | { author: string; body: string; truncated?: boolean }
  | { role: "lead" | "user" }
);
type Page = { items: Event[]; next: string | null };
export type ProfileProps = { item: OpenCase; id: string; review?: ReviewControl };
export function useProfileActivity({ item, id, review }: ProfileProps, data: Contact, l: TextFor) {
  const { queue, query, api } = item;
  const { account } = queue;
  const { policy } = account;
  const notes = account.dataFields?.includes("notes");
  const choices: Source[] = [];
  if (notes) {
    choices.push({ value: "contact", label: l("contactNotes") });
    if (
      data.companies?.state === "ready" &&
      policy?.grants.includes("note") &&
      (hasRight(policy, "manageCompanies") ||
        hasRight(policy, "writeProfileNotes") ||
        hasRight(policy, "deleteProfileNotes"))
    ) {
      for (const c of data.companies.value)
        choices.push({ value: "company:" + c.id, company: c.id, label: l("companyNotesFor") + " · " + c.name });
    }
  }
  if (data.card.state === "ready" && data.card.value.canSeeMerges && hasRight(policy, "mergeContacts"))
    choices.push({ value: "merges", label: l("profileMerges") });
  const [pick, select] = useState("");
  const [open, toggle] = useState(false);
  const source = choices.find((c) => c.value === pick) ?? choices[0];
  const merges = source?.value === "merges";
  const params = { ...query, contact: id, company: source?.company, kind: merges ? "merges" : "notes" };
  const events = useInfiniteQuery({
    gcTime: 0,
    retry: false,
    queryKey: [...queue.identity, query.externalId, query.version, "profile-activity", params],
    enabled: !!(source && open && data.card.state === "ready" && item.details && queue.enabled && !queue.denied),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => api.get<Page>("profile-activity", { ...params, after: pageParam }, signal),
    getNextPageParam: (p, _pages, _prev, used) => (p.next && !used.includes(p.next) ? p.next : undefined),
  });
  const rows = new Map<string, Event>();
  if (open && !queue.denied && !events.isError)
    for (const p of events.data?.pages ?? []) for (const v of p.items) if (!rows.has(v.id)) rows.set(v.id, v);
  const mayDelete =
    review &&
    account.canWrite &&
    !account.conversationActionsOnly &&
    policy?.grants.includes("note") &&
    policy.grants.includes("edit") &&
    policy.grants.includes("contacts") &&
    (item.details?.kind !== "ticket" || policy.grants.includes("tickets")) &&
    hasRight(policy, "deleteProfileNotes");
  return {
    choices,
    source,
    choose: select,
    open,
    toggle,
    entries: [...rows.values()],
    empty: l(merges ? "profileNoMerges" : "profileNoNotes"),
    error: events.error,
    loading: events.isFetching,
    more: events.hasNextPage && !events.isError ? () => void events.fetchNextPage() : undefined,
    refresh: () => void events.refetch(),
    remove:
      mayDelete && !merges
        ? async (note: string) => {
            const row = rows.get(note);
            if (
              !row ||
              !("body" in row) ||
              !row.body ||
              row.truncated ||
              review.busy ||
              review.batch ||
              events.isFetching
            )
              return;
            await review.prepare([query], {
              kind: "profileNoteDelete",
              id: note,
              contact: id,
              company: source?.company,
            });
          }
        : undefined,
  };
}
