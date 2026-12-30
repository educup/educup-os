import { hasRight, mayOperate } from "@agenteschat/ui/support-access";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { newClientId } from "../api/queries";
import { errorCode, sendRetries, sendWaits } from "./errors";
import { actionForm, canReview, composeNew, type FormChange, operation } from "./support-actions";
import { linkedActivityTarget } from "./support-activity";
import { accessKey, deskKeys, recentView, reconcileViews, reflectRead, trimViews } from "./support-cache";
import {
  type Account,
  type Accounts,
  type Action,
  type Candidate,
  type Conversation,
  type Cursor,
  defaultFilters,
  defaultLayout,
  type Facets,
  type Filters,
  type Grant,
  type Intent,
  type Layout,
  type Lookup,
  type Mode,
  type Page,
  type Part,
  type Preference,
  type Receipt,
  type Resource,
  type Review,
  type Target,
  type Work,
} from "./support-types";

type Query = Record<string, string | number | undefined>;
type SupportRequest = ReturnType<typeof useApi>["supportDesk"];
export function deskApi(request: SupportRequest, orgId: string, connectionId: string) {
  const path = (endpoint: string) => [connectionId, ...endpoint.split("/")].filter(Boolean);
  return {
    get: <T>(p: string, query?: Query, signal?: AbortSignal) => request<T>(orgId, path(p), { query, signal }),
    post: <T>(p: string, json: unknown, query?: Query, signal?: AbortSignal) =>
      request<T>(orgId, path(p), { method: "POST", json, query, signal }),
  };
}
export type DeskApi = ReturnType<typeof deskApi>;
export const keyOf = (s: Target) => ({ externalId: s.externalId, version: s.version });
const noStore = { gcTime: 0, retry: false } as const;
const transient = (e: unknown) => sendWaits(e) || sendRetries(e);
export function useDesk(orgId: string, userId: string, preferred?: string) {
  const request = useApi().supportDesk;
  const qc = useQueryClient();
  const root = useMemo(() => deskApi(request, orgId, ""), [request, orgId]);
  const query = useQuery({
    ...noStore,
    queryKey: [...deskKeys(orgId, userId), "accounts"],
    enabled: !!orgId && !!userId,
    queryFn: ({ signal }) => root.get<Accounts>("", undefined, signal),
    refetchInterval: 60000,
  });
  // Keep a mounted desk (including unsent text) through a transient refresh
  // failure. The first visit still waits for the signed-in account directory.
  const list = query.isError && !transient(query.error) ? undefined : query.data;
  const pending = query.isPending;
  useEffect(() => {
    if (!pending) reconcileViews(qc, orgId, userId, list);
  }, [qc, orgId, userId, pending, list]);
  const available = list?.items.find((a) => a.connectionId === preferred);
  const account = preferred ? available : (list?.items.find((a) => a.enabled && a.policy) ?? list?.items[0]);
  const refresh = useCallback(() => {
    const queryKey = deskKeys(orgId, userId);
    qc.removeQueries({ queryKey, type: "inactive" });
    return qc.invalidateQueries({ queryKey });
  }, [orgId, userId, qc]);
  return { root, query, list, account, orgId, userId, refresh };
}
export type Desk = ReturnType<typeof useDesk>;
// Older clients saved the default section order on every unrelated width
// change. Keep custom orders, including an explicit return to the old order.
const legacyOrders = [
  ["contact", "panels", "details", "related", "links", "history"],
  ["links", "related", "details", "contact", "panels", "history"],
];
function savedLayout(rows?: Preference[]) {
  const data = rows?.find((p) => p.kind === "preferences")?.data ?? defaultLayout;
  if (
    data.sectionsEdited ||
    !legacyOrders.some(
      (order) => data.sections.length === order.length && data.sections.every((key, index) => key === order[index]),
    )
  )
    return data;
  return { ...data, sections: defaultLayout.sections };
}

export function useQueue(desk: Desk, account: Account) {
  const { orgId, userId } = desk;
  const { connectionId } = account;
  const request = useApi().supportDesk;
  const api = useMemo(() => deskApi(request, orgId, connectionId), [request, orgId, connectionId]);
  const [filters, setFilters] = useState<Filters>(defaultFilters);
  const [activeView, activate] = useState<{ key: string; owner: string }>();
  const [replied, setReplied] = useState<Target>();
  const [selected, select] = useState<Target[]>([]);
  const [layout, override] = useState<Partial<Layout> | null>(null);
  const layouts = useRef<{ pending?: Partial<Layout>; saving?: Promise<void> }>({}).current;
  const qc = useQueryClient();
  const scope = useMemo(() => accessKey(account), [account]);
  const identity = useMemo(() => [...deskKeys(orgId, userId), "view", scope], [orgId, userId, scope]);
  const enabled = account.enabled && !!account.policy;
  const preferences = useQuery({
    ...noStore,
    enabled,
    queryKey: [...identity, "preferences"],
    queryFn: ({ signal }) => api.get<Preference[]>("preferences", undefined, signal),
  });
  const query = useInfiniteQuery({
    ...recentView,
    enabled,
    queryKey: [...identity, "queue", filters],
    refetchInterval: 45000,
    initialPageParam: undefined as Cursor | undefined,
    queryFn: ({ signal, pageParam }) => api.post<Page>("queue", { ...filters, cursor: pageParam }, undefined, signal),
    getNextPageParam: (p) => p.next ?? undefined,
  });
  const denied = query.isError && !transient(query.error);
  const data = denied ? undefined : query.data;
  useEffect(() => {
    if (!denied) return trimViews(qc, identity, ["queue", filters]);
    // Never detach a live observer. Remove rejected views on exit as well.
    const discard = () => qc.removeQueries({ queryKey: identity, predicate: (q) => !q.getObserversCount() });
    discard();
    return discard;
  }, [qc, identity, filters, denied]);
  const rows = useMemo(() => {
    if (!data) return [];
    if (data.pages.length === 1) return data.pages[0]?.items ?? [];
    return Array.from(new Map(data.pages.flatMap((p) => p.items).map((r) => [r.externalId, r])).values());
  }, [data]);
  const first = data?.pages[0];
  const original = savedLayout(preferences.data);
  const views = useMemo(() => preferences.data?.filter((p) => p.kind === "view") ?? [], [preferences.data]);
  const save = async (value: unknown) => {
    await api.post("preferences", value);
    await preferences.refetch();
  };
  const update = useCallback((next: Partial<Filters>, replace = false, source?: Pick<Preference, "key" | "owner">) => {
    select([]);
    if (replace || next.view) activate(source ? { key: source.key, owner: source.owner } : undefined);
    setFilters((prev) => ({ ...(replace ? defaultFilters : prev), ...next }));
  }, []);
  // Paint each local edit immediately. Serialize writes and coalesce later
  // changes, including independent edits to the sidebar while saving widths.
  const flushLayout = async () => {
    try {
      // Keep the existing preferences even if the first drag beats the first read.
      const rows = preferences.data ?? (await preferences.refetch({ cancelRefetch: false, throwOnError: true })).data;
      const base = savedLayout(rows);
      const key = [...identity, "preferences"];
      while (layouts.pending) {
        const patch = layouts.pending;
        const data = { ...base, ...patch };
        try {
          await api.post("preferences", { kind: "preferences", data });
          const state = qc.getQueryState(key);
          if (state?.fetchStatus === "idle") {
            qc.setQueryData<Preference[]>(
              key,
              (list) =>
                list && [
                  { kind: "preferences", data, owner: userId, key: "ui", shared: false },
                  ...list.filter((row) => row.kind !== "preferences"),
                ],
            );
          } else if (state && layouts.pending === patch) {
            await preferences.refetch({ throwOnError: true });
          }
        } catch (error) {
          // A newer patch includes all previous unsaved edits. Let it retry.
          if (layouts.pending === patch) throw error;
        }
        if (layouts.pending === patch) break;
      }
    } finally {
      layouts.pending = undefined;
      layouts.saving = undefined;
      override(null);
    }
  };
  const changeLayout = (changes: Partial<Layout>) => {
    layouts.pending = { ...layouts.pending, ...changes };
    override(layouts.pending);
    layouts.saving ??= flushLayout();
    return layouts.saving;
  };
  const toggle = useCallback(
    (row: Target) =>
      select((current) =>
        current.some((i) => i.externalId === row.externalId)
          ? current.filter((i) => i.externalId !== row.externalId)
          : current.length >= 50
            ? current
            : [...current, keyOf(row)],
      ),
    [],
  );
  return {
    api,
    account,
    orgId,
    userId,
    identity,
    query,
    filters,
    update,
    rows,
    counts: first?.counts,
    failed: desk.query.isError || query.isError,
    stale: desk.query.isError || query.isError || !!first?.stale,
    denied,
    asOf: first?.asOf,
    enabled,
    preferences,
    views,
    activeView: activeView && views.find((v) => v.key === activeView.key && v.owner === activeView.owner),
    save,
    layout: layout ? { ...original, ...layout } : original,
    changeLayout,
    replied,
    setReplied,
    selection: selected,
    toggle,
    clear: () => select([]),
    refresh: desk.refresh,
  };
}
// Capture the immediate successor from this queue, never from a freshly
// sorted page: only switch on a confirmed close or snooze.
export function successor(rows: Target[], s: Target) {
  const i = rows.findIndex((r) => r.externalId === s.externalId);
  const next = i >= 0 ? rows[i + 1] : undefined;
  return next ? keyOf(next) : undefined;
}
export type Queue = ReturnType<typeof useQueue>;
export function useCase(queue: Queue, target: Target) {
  const qc = useQueryClient();
  const { api, identity, enabled } = queue;
  const { externalId, version } = target;
  const query = useMemo(() => ({ externalId, version }), [externalId, version]);
  const key = [...identity, query];
  useEffect(() => trimViews(qc, identity, [query, "timeline"]), [qc, identity, query]);
  const history = useInfiniteQuery({
    ...recentView,
    enabled: enabled && !queue.denied,
    queryKey: [...key, "timeline"],
    refetchOnWindowFocus: false,
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) => api.get<Conversation>("detail", { ...query, page: pageParam }, signal),
    getNextPageParam: (p) => p.next ?? undefined,
  });
  // Local collaboration and the provider timeline authorize the exact same target
  // independently. Neither needs to wait for the other to cross the network.
  const work = useInfiniteQuery({
    ...noStore,
    queryKey: [...key, "work"],
    enabled: enabled && !queue.denied,
    refetchInterval: 20000,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => api.get<Work>("work", { ...query, before: pageParam }, signal),
    getNextPageParam: (p) => p.before ?? undefined,
  });
  const blocked =
    queue.denied || (history.isError && !transient(history.error)) || (work.isError && !transient(work.error));
  useEffect(() => {
    if (!blocked) return;
    // A refusal from either endpoint also retires its successful sibling.
    return () => qc.removeQueries({ queryKey: [...identity, query], predicate: (q) => !q.getObserversCount() });
  }, [blocked, qc, identity, query]);
  const timeline = blocked ? undefined : history.data;
  const details = timeline?.pages[0]?.details;
  const activitySource = useMemo(() => {
    const other = details && linkedActivityTarget(details);
    if (!other || !queue.account.policy?.grants.includes("tickets") || !enabled || blocked) return;
    return { api, target: other, key: [...identity, query, "activity", other] };
  }, [api, identity, query, details, queue.account.policy, enabled, blocked]);
  const parts = useMemo(() => {
    if (!timeline) return [];
    return Array.from(
      new Map(
        timeline.pages
          .flatMap((p) => p.parts)
          .map((part) => [(part.type === "source" ? "source:" : "part:") + part.id, part]),
      ).values(),
    );
  }, [timeline]);
  const collaboration = details && !work.isError ? work.data : undefined;
  const latest = collaboration?.pages[0];
  const chat = useMemo(() => {
    if (!collaboration) return [];
    return Array.from(
      new Map(
        collaboration.pages
          .slice()
          .reverse()
          .flatMap((p) => p.chat)
          .map((m) => [m.id, m]),
      ).values(),
    );
  }, [collaboration]);
  const listed = queue.rows.find((r) => r.externalId === externalId);
  const read =
    !!details &&
    !queue.failed &&
    !history.isError &&
    (listed ? listed.version === version && listed.unread : queue.query.isSuccess);
  useEffect(() => {
    if (!read) return;
    void api
      .post<{ read: boolean }>("read", {}, query)
      .then((result) => {
        if (result.read) reflectRead(qc, identity, query);
      })
      .catch(() => {});
  }, [api, query, read, qc, identity]);
  const record = useCallback(async <T>(v: unknown) => api.post<T>("work", v, query), [api, query]);
  const restricted = queue.account.conversationActionsOnly && details?.kind !== "conversation";
  const permitted = (grant: Grant) =>
    !!queue.account.policy?.grants.includes(grant) &&
    ((grant !== "reply" && grant !== "note") || mayOperate(queue.account.policy, grant, details?.kind === "ticket")) &&
    !(restricted && (grant === "note" || grant === "reply" || grant === "triage"));
  // Profile writes do not necessarily advance the conversation version.
  // Clear removed content immediately, and refresh only the affected case.
  function afterChange(kind?: string) {
    if (!kind) return;
    const scope = [...identity, externalId, version];
    const profile = kind === "profileNoteDelete" || kind.startsWith("contact") || kind.startsWith("company");
    const note = kind === "contactNote" || kind === "companyNote" || kind === "profileNoteDelete";
    if (profile) {
      void qc.resetQueries({ queryKey: [...scope, "profile-activity"] });
      if (!note) void qc.invalidateQueries({ queryKey: [...scope, "contact"] });
    }
    if (kind === "redact") void qc.resetQueries({ queryKey: [...key, "timeline"] });
    else if (profile && !note) void qc.invalidateQueries({ queryKey: [...key, "timeline"] });
    if (profile || kind === "redact") void qc.invalidateQueries({ queryKey: [...scope, "history"] });
  }
  const newer = !!listed && listed.version !== version;
  return {
    api,
    query,
    afterChange,
    history,
    details,
    parts,
    activitySource,
    work,
    latest,
    chat,
    record,
    queue,
    permitted,
    blocked,
    newer,
  };
}
export type OpenCase = ReturnType<typeof useCase>;

// Changing the target remounts the case. Only a refresh of the same version
// needs to revalidate its active queries and any dependent panels.
export async function refreshCurrentCase(item: OpenCase, next?: Target) {
  if (!next || next.externalId !== item.query.externalId || next.version !== item.query.version) return false;
  const [history, work] = await Promise.all([item.history.refetch(), item.work.refetch()]);
  return history.isSuccess && work.isSuccess;
}
/** Per-person, per-case queries are ephemeral. Never reuse panel data between accounts or versions. */
export function useCaseRead<T>(item: OpenCase, path: string, params: Query = {}, enabled = true) {
  const { api, query, queue } = item;
  return useQuery({
    ...noStore,
    queryKey: [...queue.identity, query.externalId, query.version, path, params],
    enabled: enabled && queue.enabled && !!item.details,
    queryFn: ({ signal }) => api.get<T>(path, { ...params, ...query }, signal),
  });
}
export function useComparedHistory(queue: Queue, target: Target) {
  const { externalId, version } = target;
  return useInfiniteQuery({
    ...noStore,
    queryKey: [...queue.identity, "compare", externalId, version],
    enabled: queue.enabled && !queue.denied && !!externalId,
    initialPageParam: 1,
    queryFn: ({ signal, pageParam }) =>
      queue.api.get<Conversation>("detail", { externalId, version, page: pageParam }, signal),
    getNextPageParam: (p) => p.next ?? undefined,
  });
}

import { deliveryMarks, rebaseMarks, type Written } from "./support-writing";
// Only allow ordinary public text. Keep the source in the current case and never
// prefill the address book, other participants, subject, attachments or activity.
export const publicText = (p: Part) =>
  !p.redacted &&
  !!p.body.trim() &&
  p.body.length <= 25000 &&
  ["source", "message", "reply", "comment", "sent"].includes(p.type) &&
  ["user", "contact", "lead", "admin", "bot"].includes(p.role) &&
  !["failed", "bounced"].includes(p.delivery ?? "");
export function useMessageCopy(item: OpenCase, outdated: boolean) {
  const { account } = item.queue;
  const [part, select] = useState<Part>();
  const allowed =
    !outdated &&
    !item.newer &&
    !item.blocked &&
    item.details?.kind === "conversation" &&
    composeNew(account) &&
    hasRight(account.policy, "startEmail") &&
    account.includeContacts !== false &&
    (account.dataFields?.includes("email") ?? true);
  const text =
    allowed &&
    part &&
    publicText(part) &&
    item.parts.some((p) => p.id === part.id && p.type === part.type && p.body === part.body && publicText(p))
      ? part.body
      : undefined;
  useEffect(() => {
    if (part && !text) select(undefined);
  }, [part, text]);
  return { pick: allowed ? select : undefined, text, close: () => select(undefined) };
}
export function useNewMessage(queue: Queue, copiedText?: string) {
  const [contact, pick] = useState<Candidate>();
  const [a, set] = useState(() => ({
    ...actionForm({ priority: null, ticket: null, contacts: [] }),
    ...(copiedText ? { body: copiedText, channel: "email" } : {}),
  }));
  const [marks, mark] = useState<Written["marks"]>([]);
  const change: FormChange = (patch) => {
    if (patch.body !== undefined) mark(rebaseMarks({ text: a.body, marks }, patch.body));
    set((prev) => ({ ...prev, ...patch }));
  };
  const choose = (v?: Candidate) => {
    if (copiedText && v && !v.email) return;
    pick(v);
    change({
      contact: v?.id ?? "",
      cc: [],
      bcc: [],
      ...(copiedText ? { channel: "email" } : !v?.email ? { channel: "in_app" as const } : {}),
    });
  };
  const people = usePeople(queue, !contact);
  return {
    contact,
    choose,
    a,
    change,
    enabled: canReview("outbound", a, 0) && (!copiedText || (!!contact?.email && a.channel === "email")),
    marks,
    write: (w: Written) => {
      mark(w.marks);
      set((prev) => ({ ...prev, body: w.text }));
    },
    intent: () => ({ ...operation("outbound", a), ...deliveryMarks({ text: a.body, marks }) }),
    people: copiedText ? { ...people, items: people.items.filter((v) => !!v.email) } : people,
  };
}
export function usePeople(queue: Queue, enabled = true) {
  const [text, set] = useState("");
  const [term, apply] = useState("");
  useEffect(() => {
    const t = setTimeout(() => apply(text.trim()), 220);
    return () => clearTimeout(t);
  }, [text]);
  const active = enabled && term.length >= 2 && term === text.trim() && queue.enabled && !queue.denied;
  const data = useQuery({
    ...noStore,
    queryKey: [...queue.identity, "people", term],
    enabled: active,
    queryFn: ({ signal }) => queue.api.post<Candidate[]>("people", { text: term }, undefined, signal),
  });
  return {
    text,
    set,
    items: active && !data.isError ? (data.data ?? []) : [],
    pending: text.trim().length >= 2 && (term !== text.trim() || data.isFetching),
    error: active ? data.error : null,
    retry: () => data.refetch(),
  };
}
export function useFacets(queue: Queue, enabled = true) {
  const kind = queue.filters.view === "tickets" ? "ticket" : "conversation";
  return useQuery({
    ...recentView,
    enabled: enabled && queue.enabled && !queue.denied,
    queryKey: [...queue.identity, "facets", kind],
    queryFn: ({ signal }) => queue.api.get<Facets>("facets", { kind }, signal),
  });
}
export function useBulkTags(queue: Queue, enabled: boolean) {
  const allowed = enabled && !!queue.selection.length && hasRight(queue.account.policy, "tagCases");
  const query = useFacets(queue, allowed);
  return allowed && !query.isError ? (query.data?.tags ?? []) : [];
}
export function useFilterChoices(queue: Queue, filters: Filters) {
  const [term, search] = useState("");
  const choices = useFacets(queue);
  const data = choices.isError ? undefined : choices.data;
  const tags = data?.tags ?? [];
  const selected = filters.tags ?? [];
  const available = tags.filter(
    (t) => !selected.includes(t.id) && t.name.toLowerCase().includes(term.trim().toLowerCase()),
  );
  const names = (values: string[] = []) => values.map((id) => ({ id, name: id }));
  const scopes = [
    "messages",
    ...(queue.account.policy?.grants.includes("note") ? ["notes"] : []),
    ...(queue.account.policy?.grants.includes("contacts") ? ["contacts"] : []),
    "metadata",
  ];
  const conditions = filters.conditions ?? [];
  const fields = names(data?.attributes).filter((t) => !conditions.some((v) => v.field === t.id));
  const holdField = () =>
    filters.field && conditions.length < 7
      ? {
          conditions: [...conditions, { field: filters.field, equals: filters.equals }],
          field: undefined,
          equals: undefined,
        }
      : {};
  const dropField = (field: string) => ({
    conditions: conditions.length > 1 ? conditions.filter((v) => v.field !== field) : undefined,
  });
  const addTag = (id: string) => {
    search("");
    return { tags: [...selected, id].slice(0, 20) };
  };
  const removeTag = (id: string) => ({
    tags: selected.length > 1 ? selected.filter((t) => t !== id) : undefined,
    matchTags: selected.length > 2 ? filters.matchTags : undefined,
  });
  return {
    choices,
    term,
    search,
    tags,
    selected,
    available,
    addTag,
    removeTag,
    scopes,
    conditions,
    fields,
    holdField,
    dropField,
    channels: names(data?.channels),
    attributes: names(data?.attributes),
  };
}
export function useTemplates(item: OpenCase) {
  const { queue } = item;
  const [key, select] = useState("");
  const [name, rename] = useState("");
  const [body, edit] = useState("");
  const [open, toggle] = useState(false);
  const audience = item.details?.team;
  const policy = queue.account.policy;
  const allowed = hasRight(policy, "manageMacros") && policy?.grants.includes("share") && !queue.failed;
  const rows =
    queue.preferences.data?.filter(
      (v): v is Extract<Preference, { kind: "template" }> =>
        v.kind === "template" && v.owner === queue.userId && v.data.audience === audience,
    ) ?? [];
  const pick = (id: string) => {
    const row = rows.find((v) => v.key === id);
    select(id);
    rename(row?.data.name ?? "");
    edit(row?.data.body ?? "");
  };
  const save = async (remove: boolean) => {
    if (!allowed || !audience || (remove && !key)) return;
    await queue.save(
      remove
        ? { kind: "removeTemplate", key }
        : { kind: "template", key: key || newClientId(), data: { name, body, audience } },
    );
    pick("");
    toggle(false);
  };
  const audienceName = queue.account.teams.find((t) => "team:" + t.id === audience)?.name || audience;
  return { name, rename, key, rows, pick, save, body, edit, open, toggle, allowed, audienceName };
}
export function useLibrary(item: OpenCase, source: "macros" | "articles") {
  const { api, queue } = item;
  const [text, write] = useState("");
  const [query, search] = useState("");
  const articles = source === "articles";
  const idle = articles && !query;
  const enabled = queue.enabled && !!item.details && !idle;
  const data = useInfiniteQuery({
    ...noStore,
    enabled,
    queryKey: [...queue.identity, item.query, "library", source, query],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      api.get<Lookup<Resource[]> & { next?: string | null }>(
        "resources",
        { source, query, after: pageParam, ...item.query },
        signal,
      ),
    getNextPageParam: (page) => (page.state === "ready" ? page.next : null),
  });
  const last = data.data?.pages.at(-1);
  const items = useMemo(
    () =>
      Array.from(
        new Map(
          data.data?.pages.flatMap((page) => (page.state === "ready" ? page.value.map((v) => [v.id, v] as const) : [])),
        ).values(),
      ),
    [data.data],
  );
  const edit = (value: string) => {
    write(value);
    if (!value.trim()) search("");
  };
  const submit = () => {
    const term = text.trim();
    if (term !== query) search(term);
    else if (enabled && !data.isFetching) void data.refetch();
  };
  return {
    data,
    text,
    edit,
    submit,
    idle,
    limit: articles ? 180 : 250,
    disabled: (articles && !text.trim()) || (query === text.trim() && data.isFetching),
    items: enabled && !data.isError && last?.state === "ready" ? items : [],
    state: last?.state,
  };
}
export const unresolvedFields = (text: string) => /\{\{[^{}]*\}\}/.test(text);

export type Outcome = { externalId: string; state: string; receipt?: Receipt; code?: string };
export type Batch = { reviews: { intent: Intent; review: Review }[]; errors: Outcome[] };
export async function reviewBatch(
  api: DeskApi,
  targets: Target[],
  action: Action,
  signal?: AbortSignal,
): Promise<Batch> {
  const result: Batch = { reviews: [], errors: [] };
  if (!targets.length || targets.length > 50 || new Set(targets.map((t) => t.externalId)).size !== targets.length)
    throw new Error("Invalid selection");
  // Only read-only previews overlap. Preserve the operator's selection order even
  // when requests finish out of order. Confirmed writes below remain sequential.
  let cursor = 0;
  const slots: (Batch["reviews"][number] | Outcome)[] = [];
  const worker = async () => {
    for (;;) {
      signal?.throwIfAborted();
      const index = cursor++;
      const target = targets[index];
      if (!target) return;
      const intent: Intent = { ...keyOf(target), action, id: newClientId(), bulk: targets.length > 1 };
      try {
        const review = await api.post<Review>("review", intent, undefined, signal);
        if (review.id !== intent.id || review.externalId !== target.externalId || review.version !== target.version)
          throw new Error("Review changed");
        slots[index] = { intent, review };
      } catch (e) {
        signal?.throwIfAborted();
        const code =
          e instanceof ApiError &&
          e.code === "invalid_request" &&
          typeof e.params?.issue === "string" &&
          ["recipientOptOut", "mergeUser", "mergeRefused", "companyExists"].includes(e.params.issue)
            ? e.params.issue
            : errorCode(e);
        slots[index] = { externalId: target.externalId, state: "blocked", code };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, targets.length) }, worker));
  for (const v of slots)
    if ("review" in v) result.reviews.push(v);
    else result.errors.push(v);
  return result;
}
export async function executeBatch(api: DeskApi, batch: Batch, signal?: AbortSignal) {
  const results: Outcome[] = [...batch.errors];
  for (const { intent, review } of batch.reviews) {
    if (signal?.aborted) {
      results.push({ externalId: intent.externalId, state: "cancelled" });
      continue;
    }
    try {
      const receipt = await api.post<Receipt>(
        "execute",
        { confirmation: review.confirmation, request: intent },
        undefined,
        signal,
      );
      results.push({ externalId: intent.externalId, state: receipt.state, receipt });
    } catch (e) {
      // A lost HTTP response might follow a provider write. Keep the draft, never retry on reconnect.
      results.push({ externalId: intent.externalId, state: "uncertain", code: errorCode(e) ?? undefined });
    }
  }
  return results;
}

export function useReview(api: DeskApi, scope: string) {
  const [batch, show] = useState<Batch | null>(null);
  const [results, report] = useState<Outcome[]>([]);
  const [busy, wait] = useState(false);
  const running = useRef<AbortController | null>(null);
  const [writing, commit] = useState(false);
  const reset = useCallback(() => {
    running.current?.abort();
    running.current = null;
    show(null);
    wait(false);
    commit(false);
  }, []);
  const cancel = useCallback(() => {
    if (!writing) reset();
  }, [reset, writing]);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current !== scope) {
      previousScope.current = scope;
      reset();
      report([]);
    }
    return () => running.current?.abort();
  }, [scope, reset]);
  const prepare = async (targets: Target[], action: Action) => {
    if (running.current) return;
    const lock = new AbortController();
    running.current = lock;
    wait(true);
    show(null);
    report([]);
    try {
      const reviewed = await reviewBatch(api, targets, action, lock.signal);
      if (!lock.signal.aborted) show(reviewed);
    } finally {
      if (running.current === lock) {
        running.current = null;
        wait(false);
      }
    }
  };
  const confirm = async () => {
    if (!batch || running.current) return;
    const lock = new AbortController();
    running.current = lock;
    wait(true);
    show(null);
    commit(true);
    try {
      const done = await executeBatch(api, batch, lock.signal);
      if (!lock.signal.aborted) {
        report(done);
        return done;
      }
    } finally {
      if (running.current === lock) {
        running.current = null;
        wait(false);
        commit(false);
      }
    }
  };
  return { batch, results, prepare, confirm, cancel, busy, writing };
}
export type ReviewControl = ReturnType<typeof useReview>;
export type AuthorMode = Mode | "view";
