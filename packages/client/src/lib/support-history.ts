import { hasRight } from "@agenteschat/ui/support-access";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { dayBound, localDate, priorities } from "./support-actions";
import { duration } from "./support-dashboard";
import type { OpenCase, Queue } from "./support-desk";
import type { Part } from "./support-types";
import { localZone, type TextFor, type Word } from "./support-words";

export type PastCase = {
  externalId: string;
  title: string;
  channel: string;
  state: string;
  updated: number;
  url: string;
};
type PastList = { items: PastCase[]; next: string | null };
type PastPage = { parts: Part[]; next: number | null };
type SidePage = { threads: { id: string; partial: boolean; parts: Part[] }[]; available: boolean; next: number | null };
type Document = { name: string; data: string; type: string; partial: boolean };
const once = { gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;
export const canLookBack = (queue: Queue) =>
  !!queue.account.historyDays && !queue.denied && hasRight(queue.account.policy, "olderHistory");
const emptyCriteria = { from: "", until: "", state: "", channel: "", priority: "", email: "", category: "" };
type ArchiveFields = typeof emptyCriteria;
const channelNames = {
  conversation: "messenger",
  email: "email",
  phone_call: "archivePhone",
  facebook: "Facebook",
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  sms: "SMS",
  twitter: "X",
  push: "Push",
} as const;
export function archiveQuery(kind: "conversation" | "ticket", query: string, values: ArchiveFields) {
  const term = query.trim();
  const from = dayBound(values.from, false),
    until = dayBound(values.until, true);
  const ticket = kind === "ticket";
  const email = (!ticket && values.email.trim()) || undefined;
  const filters = {
    from,
    until,
    open: values.state ? values.state === "open" : undefined,
    category: (ticket && values.category) || undefined,
    channel: (!ticket && values.channel) || undefined,
    priority: (!ticket && values.priority) || undefined,
    email,
  };
  const n = Object.values(filters).filter((v) => v !== undefined).length;
  const problem: Word | undefined =
    (values.from && !from) || (values.until && !until) || (from && until && from > until)
      ? "invalidDateRange"
      : email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)
        ? "archiveMailHelp"
        : !ticket && term.split(/\s+/).length > 8
          ? "archiveWords"
          : undefined;
  const valid = !problem && (term.length >= 2 || /^\d$/.test(term) || (!term && n > 0));
  return { input: { term, kind, ...filters }, valid, problem, n };
}
/** Use whole local calendar days. A rolling import can start partway through
 * the cutoff day, so only promise days that are entirely before it. */
export function dateShortcuts(now: number, days?: number) {
  const date = new Date(now);
  const year = date.getFullYear(),
    month = date.getMonth();
  const iso = (y: number, m: number, day: number) => localDate(new Date(y, m, day, 12).getTime()).slice(0, 10);
  const options = [
    { key: "anyDate", from: "", until: "" },
    { key: "previousMonth", from: iso(year, month - 1, 1), until: iso(year, month, 0) },
    { key: "previousYear", from: iso(year - 1, 0, 1), until: iso(year, 0, 0) },
  ] as const;
  if (!days || days < 1) return options;
  const cut = new Date(now - days * 86400000);
  return [
    ...options,
    { key: "beforeImport" as const, from: "", until: iso(cut.getFullYear(), cut.getMonth(), cut.getDate() - 1) },
  ];
}
export function useArchive(queue: Queue, l: TextFor, now: number) {
  const account = queue.account;
  const tickets = !!account.includeTickets && !!account.policy?.grants.includes("tickets");
  const [selected, setKind] = useState(
    queue.filters.view === "tickets" ? ("ticket" as const) : ("conversation" as const),
  );
  const kind = selected === "ticket" && tickets ? "ticket" : "conversation";
  const [text, edit] = useState((queue.filters.query ?? "").slice(0, 180));
  const [values, setValues] = useState(emptyCriteria);
  const [more, toggle] = useState(false);
  const change = (key: keyof ArchiveFields, value: string) => setValues((old) => ({ ...old, [key]: value }));
  const mail =
    kind === "conversation" && account.dataFields?.includes("email") && account.policy?.grants.includes("contacts");
  const { input, valid, problem, n } = archiveQuery(kind, text, mail ? values : { ...values, email: "" });
  const [last, search] = useState<typeof input>();
  const [item, select] = useState<PastCase>();
  const active = canLookBack(queue) && queue.enabled;
  const current = last && JSON.stringify(input) === JSON.stringify(last) ? last : undefined;
  const results = useInfiniteQuery({
    ...once,
    queryKey: [...queue.identity, "older", current],
    enabled: active && !!current && !item,
    initialPageParam: "",
    queryFn: ({ signal, pageParam }) =>
      queue.api.post<PastList>(
        "archive",
        { operation: "find", ...current, after: pageParam || undefined },
        undefined,
        signal,
      ),
    getNextPageParam: (v) => v.next ?? undefined,
    staleTime: 30000,
  });
  const page = useInfiniteQuery({
    ...once,
    queryKey: [...queue.identity, "older-case", item?.externalId, item?.updated],
    enabled: active && !!item,
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) =>
      queue.api.post<PastPage>(
        "archive",
        { operation: "history", externalId: item?.externalId, updated: item?.updated, page: pageParam },
        undefined,
        signal,
      ),
    getNextPageParam: (v) => v.next ?? undefined,
  });
  const request = item ? page : results;
  const run = () => {
    if (!valid || !active || request.isFetching) return;
    select(undefined);
    if (current) void results.refetch();
    else search(input);
    toggle(false);
  };
  const options = (title: Word, key: keyof ArchiveFields, items: Record<string, string>) => ({
    title: l(title),
    value: values[key],
    change: (v: string) => change(key, v),
    items: [{ label: l("all"), value: "" }, ...Object.entries(items).map(([value, label]) => ({ value, label }))],
  });
  const source = tickets
    ? {
        title: l("archiveSearchIn"),
        value: kind,
        change: (v: string) => {
          if ((v === "ticket" || v === "conversation") && v !== kind) {
            setKind(v);
            setValues(emptyCriteria);
            search(undefined);
          }
        },
        items: [
          { value: "conversation", label: l("conversation") },
          { value: "ticket", label: l("tickets") },
        ],
      }
    : undefined;
  const periods = dateShortcuts(now, account.historyDays);
  const period = periods.find((p) => p.from === values.from && p.until === values.until);
  const dates = {
    title: l("dateShortcut"),
    value: period?.key ?? "chooseDates",
    items: [
      ...periods.map((p) => ({ value: p.key as string, label: l(p.key) })),
      ...(!period ? [{ value: "chooseDates", label: l("chooseDates") }] : []),
    ],
    change: (key: string) => {
      const p = periods.find((v) => v.key === key);
      if (p) setValues((old) => ({ ...old, from: p.from, until: p.until }));
    },
  };
  const choices = [
    options("state", "state", { open: l("open"), closed: l("closed") }),
    ...(kind === "ticket"
      ? [
          options("archiveGroup", "category", {
            request: l("customer"),
            task: l("schemaInternal"),
            tracker: l("schemaTracker"),
          }),
        ]
      : [
          options(
            "archiveSource",
            "channel",
            Object.fromEntries(
              Object.entries(channelNames).map(([key, v]) => [
                key,
                v === "messenger" || v === "email" || v === "archivePhone" ? l(v) : v,
              ]),
            ),
          ),
          options("archivePriority", "priority", Object.fromEntries(priorities.map((key) => [key, l(key)]))),
        ]),
  ];
  const reset = () => {
    setValues(emptyCriteria);
    search(undefined);
  };
  const rows = active && current && !results.isError ? (results.data?.pages.flatMap((p) => p.items) ?? []) : [];
  const unique = new Map(rows.map((row) => [row.externalId, row]));
  return {
    text,
    edit,
    source,
    kind,
    valid,
    problem,
    mail,
    change,
    values,
    dates,
    choices,
    reset,
    expanded: more,
    toggle,
    filterLabel: l("filters") + (n ? " · " + n : ""),
    changed: !!last && !current,
    term: current,
    run,
    item,
    select,
    rows: [...unique.values()],
    parts: active && !page.isError ? (page.data?.pages.flatMap((p) => p.parts) ?? []) : [],
    loading: request.isFetching,
    error: request.error,
    more: request.hasNextPage ? () => request.fetchNextPage() : undefined,
  };
}
type Intervals = { available: boolean; periods: { team: string; start: number; end: number | null }[] };
export function canReadHandling(item: OpenCase) {
  const { account, enabled, denied } = item.queue;
  return (
    item.details?.kind === "conversation" &&
    enabled &&
    !denied &&
    account.policy?.deskRole === "supervisor" &&
    hasRight(account.policy, "teamReports")
  );
}

export function useHandling(item: OpenCase, l: TextFor, locale: string, time: (value: string) => string) {
  const [limit, setLimit] = useState(8);
  const active = canReadHandling(item);
  const request = useQuery({
    ...once,
    queryKey: [...item.queue.identity, item.query, "handling"],
    enabled: active,
    queryFn: ({ signal }) => item.api.get<Intervals>("handling", item.query, signal),
  });
  const response = active && !request.isError ? request.data : undefined;
  const periods = response?.available ? response.periods : [];
  const completed = periods.filter((p) => p.end !== null);
  const teams = new Map(item.queue.account.teams.map((t) => ["team:" + t.id, t.name]));
  const when = (v: number) => time(new Date(v).toISOString());
  return {
    note:
      request.isError || response?.available === false
        ? l("intervalUnavailable")
        : !response
          ? l("loading")
          : !periods.length
            ? l("intervalEmpty")
            : l("intervalHint"),
    total: completed.length
      ? duration(
          completed.reduce((sum, p) => sum + ((p.end ?? p.start) - p.start), 0),
          locale,
        )
      : null,
    rows: periods.slice(0, limit).map((p, i) => ({
      id: p.team + "-" + p.start + "-" + i,
      team: p.team === "unassigned" ? l("unassigned") : teams.get(p.team) || l("teamInbox") + " · " + p.team.slice(5),
      time: p.end === null ? when(p.start) : when(p.start) + " – " + when(p.end),
      value: p.end === null ? l("intervalOpen") : duration(p.end - p.start, locale),
    })),
    more: periods.length > limit ? () => setLimit((v) => v + 8) : undefined,
    retry: request.isError ? () => void request.refetch() : undefined,
  };
}

export function canReadSide(item: OpenCase) {
  return item.details?.kind === "conversation" && item.permitted("chat") && item.permitted("note");
}
export function useSideThreads(item: OpenCase, show: boolean) {
  const active = show && item.queue.enabled && !item.queue.denied && canReadSide(item);
  const q = useInfiniteQuery({
    ...once,
    queryKey: [...item.queue.identity, item.query, "side-threads"],
    enabled: active,
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) =>
      item.api.get<SidePage>("side-threads", { ...item.query, page: pageParam }, signal),
    getNextPageParam: (v) => v.next ?? undefined,
  });
  return {
    loading: q.isFetching,
    error: q.error,
    unavailable: q.data?.pages.some((p) => !p.available),
    threads: active && !q.isError ? (q.data?.pages.flatMap((p) => p.threads) ?? []) : [],
    more: q.hasNextPage ? () => q.fetchNextPage() : undefined,
  };
}
export const canExport = (item: OpenCase) =>
  !item.queue.denied &&
  !!item.details &&
  (!item.details.ticket || item.details.ticket.category === "Customer") &&
  hasRight(item.queue.account.policy, "downloadCases");
export function useExportZone(item: OpenCase) {
  const [zone, select] = useState(localZone || "UTC");
  const office = item.queue.account.service?.hours?.zone;
  const zones = [...new Set([localZone || "UTC", ...(office ? [office] : []), "UTC"])];
  return { zone: zones.includes(zone) ? zone : (zones[0] ?? "UTC"), zones, select };
}
export async function historyFile(item: OpenCase, format: "pdf" | "text", lang: string, zone: string) {
  const language = lang.split("-")[0];
  const locale = language === "pt" || language === "es" ? language : "en";
  const result = await item.api.post<Document>("export", { format, locale, zone }, item.query);
  const bytes = Uint8Array.from(atob(result.data), (ch) => ch.charCodeAt(0));
  return { bytes, name: result.name, type: result.type, partial: result.partial };
}
