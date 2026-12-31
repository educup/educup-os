import { type DiffLine, diffLines } from "@agenteschat/ui/diff";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useApi } from "../api/context";
import { useChannels } from "../api/queries";
import { type SourceWord, sourceError, sourceText } from "./configuration-words";
import { errorCode, isGone } from "./errors";
import { formatBytes } from "./files";

export type SourceScope = "personal" | "workspace";
type Kind = "skill" | "instructions" | "mcp-server";
type Part = "overview" | "resources" | "history" | "settings" | "agents";
type Access = "disabled" | "allow" | "ask";
type Sharing = "private" | "ask" | "trusted" | "anywhere";
type Limit = { sharing: Sharing; trustedChannels: string[] };
type Tool = { name: string; description: string; digest: string; inputSchema?: unknown };
type Permission = { mode: Access; policy?: Limit };
type Choice = Permission & {
  external?: boolean;
  endpoint?: string;
  connectionId?: string;
  machineId?: string;
  tools?: Record<string, Permission & { digest: string }>;
};
type Preferences = { inherit: ("skill" | "instructions")[]; overrides: Record<string, Choice> };
type Capability =
  | "available"
  | "disabled"
  | "incompatible"
  | "missing-dependency"
  | "authentication-required"
  | "offline"
  | "restricted"
  | "approval-required"
  | "unknown";
type Endpoint = {
  name: string;
  endpoint:
    | { transport: "stdio"; command: string }
    | { transport: "streamable-http"; url: string; authentication: { type: string; reference?: string } };
  accounts: { id: string; label: string }[];
};
type Item = {
  resourceId: string;
  id: string;
  name: string;
  kind: Kind;
  description: string | null;
  version: number;
  requirements: unknown;
  state: "active" | "retired";
};
type BindingItem = Item & { availability: Capability; mode: Access; endpoints: Endpoint[] };
type Binding = {
  preferences: Preferences;
  revision: number;
  external: boolean;
  machine: { id: string; name: string; online: boolean } | null;
  resources: BindingItem[];
};
type Detail = { spec: Record<string, unknown>; files: { path: string; content?: string; bytes?: number }[] | null };
type Preview = { before: Detail | null; after: Detail | null };
type Version = {
  revision: number;
  label: string;
  digest: string;
  summary: { creates: number; updates: number; retirements: number };
  createdAt: string;
};
type Page<T> = { items: T[]; nextCursor: string | number | null };
type Agent = { id: string; name: string; handle: string; external: boolean };
type Ref = { kind: Kind; id: string; reason?: string };
const actions = ["creates", "updates", "retirements", "unchanged", "requiredApprovals", "conflicts"] as const;
type Review = {
  planId: string;
  manifestDigest: string;
  revision: string;
  baseRevision: number;
  missingBlobs: string[];
  approved: boolean;
  expiresAt: string;
} & Record<(typeof actions)[number], Ref[]>;
const kinds = ["skill", "instructions", "mcp-server"] as const;
const permissions = ["read", "plan", "sync", "skills:sync", "instructions:sync", "mcp:sync"] as const;
type Scope = (typeof permissions)[number];
const initialScopes: Scope[] = ["read", "plan", "sync", "skills:sync", "instructions:sync"];
const initialDays = "30";
type Source = {
  id: string;
  name: string;
  scope: SourceScope;
  enabled: boolean;
  disconnectedAt: string | null;
  kind: "push" | "copy";
  revision: number;
  policy: Limit;
  lastSyncAt: string | null;
  credential: { expiresAt: string; scopes: Scope[] } | null;
};
type Status = Source & {
  counts: Record<Kind, number>;
  pending: { id: string; approved: boolean; reviewRequired: boolean; conflicts: number; expiresAt: string }[];
};
type Library = { canManageWorkspace: boolean; available: boolean; sources: Source[] };
type Location = {
  id?: string;
  part?: Part;
  agent?: string;
  resource?: string;
  review?: string;
  ref?: string;
  disconnect?: boolean;
  credential?: boolean;
  create?: boolean;
  detach?: boolean;
  edit?: boolean;
  /** The name of what opens, already read on the page before: its heading while the rest loads. */
  label?: string;
};
type View = {
  /** The page these answers belong to (`keyOf`), and the filter they were read with. */
  at: string;
  query: string;
  /** Something was just changed: what it held is not shown again before the server answers. */
  stale?: boolean;
  list?: Library;
  source?: Status;
  catalog?: Page<Item>;
  history?: Page<Version>;
  detail?: Item & Detail;
  review?: Review;
  compare?: Preview;
  agents?: Agent[];
  binding?: Binding;
  impact?: { revision: number; resources: number; agents: string[] };
};
type Query = Record<string, string | number | undefined>;
type CatalogReturn = { org: string; source: string; revision: number; query: string; page: Page<Item> };
type AccessFilter = "all" | "available" | "noAccess" | "needsAttention" | "unsaved";
type Visit = { at: string; query: Query; typed: string; shown: number; access?: AccessFilter; catalog?: CatalogReturn };
/** A question before something that cannot be taken back. `detail`: what will run or be approved, word for word. */
export type SourceAlert = {
  title: string;
  message: string;
  detail?: string;
  action: string;
  cancel: string;
  danger: boolean;
  expiresAt?: string;
  run: () => void;
};
type Option = { key: string; label: string };
/** `done` and `waiting` as the kit's chips: a result, and what waits on a person. */
export type SourceState = {
  label: string;
  tone: "neutral" | "waiting" | "done" | "danger";
  icon?: "check" | "pause" | "block" | "alert" | "clock";
};
export type SourceAction = {
  type: "action";
  label: string;
  /** What it does, in sight beside it. */
  hint?: string;
  press: () => void;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** This one is running: the others are only off. */
  loading?: boolean;
};
type Fact = { label: string; value: string; state?: SourceState };
export type SourceChoice = {
  type: "choose";
  label: string;
  options: Option[];
  value: string;
  change: (s: string) => void;
  /** Few and short: every option in sight. */
  compact?: boolean;
};
export type SourceControl =
  | SourceAction
  /** A row that opens a page of its own. */
  | {
      type: "open";
      label: string;
      hint?: string;
      value?: string;
      state?: SourceState;
      agentId?: string;
      press: () => void;
    }
  /** One line of a record, with what may be done to it. */
  | { type: "entry"; label: string; hint?: string; state?: SourceState; action?: SourceAction }
  | { type: "facts"; label: string; facts: Fact[] }
  | { type: "copy"; label: string; value: string; copied: boolean; secret?: boolean; press: () => void }
  | { type: "note"; label: string; tone?: "warn" | "danger"; action?: SourceAction }
  | { type: "empty"; label: string; hint?: string; action?: SourceAction }
  | { type: "code"; label: string; value: string; folded?: boolean }
  | { type: "diff"; label: string; lines: DiffLine[]; added: string; removed: string }
  | { type: "check"; label: string; hint?: string; value: boolean; change: (on: boolean) => void }
  | {
      type: "field";
      label: string;
      hint?: string;
      error?: string;
      value: string;
      change: (s: string) => void;
      multiline?: boolean;
      numeric?: boolean;
    }
  | {
      type: "filter";
      label: string;
      value: string;
      change: (s: string) => void;
      choices: SourceChoice[];
    }
  | SourceChoice;
/** `end`: a long or secondary group, folded behind its title and this word. */
export type SourceGroup = { title: string; hint?: string; rows: SourceControl[]; end?: string };
type Options = {
  orgId: string;
  language: string;
  agentId?: string;
  scope?: SourceScope;
  advanced?: boolean;
  copy: (value: string, secret: boolean) => Promise<unknown>;
  client: "mobile" | "desktop" | "web";
  open: (url: string, name: string) => Promise<"returned" | "leaving" | "closed">;
  error: (error: unknown) => string;
  /** A short word that something was done (the app's toast). */
  say: (text: string) => void;
};
type Request = ReturnType<typeof useApi>["configuration"];

/** Two values with the same content, whatever order their fields or picks were set in. */
const stable = (data: unknown): string => {
  if (Array.isArray(data)) return "[" + data.map(stable).sort().join() + "]";
  if (data && typeof data === "object")
    return (
      "{" +
      Object.entries(data)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => k + ":" + stable(v))
        .join() +
      "}"
    );
  return JSON.stringify(data) ?? "";
};
const keyOf = ({ label: _, ...loc }: Location) => stable(loc);

async function fetchView(
  request: Request,
  org: string,
  loc: Location,
  signal: AbortSignal,
  filter: Query,
  previous?: CatalogReturn,
): Promise<Omit<View, "at" | "query">> {
  const read = <T>(path: string[], query?: Query) => request<T>(org, path, { signal, query });
  const id = loc.id;
  if (!id) return { list: await read<Library>([]) };
  const source = read<Status>([id]);
  const rest = async (): Promise<Omit<View, "at" | "query">> => {
    if (loc.review)
      return loc.ref
        ? { compare: await read<Preview>([id, "plans", loc.review], { resource: loc.ref }) }
        : { review: await read<Review>([id, "plans", loc.review]) };
    if (loc.disconnect) {
      const [agents, impact] = await Promise.all([
        read<{ items: Agent[] }>([id, "agents"]),
        read<NonNullable<View["impact"]>>([id, "disconnect"]),
      ]);
      return { agents: agents.items, impact };
    }
    if (loc.part === "agents") {
      const agents = (await read<{ items: Agent[] }>([id, "agents"])).items;
      return loc.agent && agents.some((a) => a.id === loc.agent)
        ? { agents, binding: await read<Binding>([id, "agents", loc.agent]) }
        : { agents };
    }
    if (loc.part === "resources") {
      if (loc.resource) return { detail: await read<Item & Detail>([id, "resources", loc.resource]) };
      // Going back to a long list: keep all the pages, only after the server confirms access and the same revision.
      if (previous?.org === org && previous.source === id && previous.query === stable(filter)) {
        const current = await source;
        if (!current.disconnectedAt && previous.revision === current.revision) return { catalog: previous.page };
      }
      return { catalog: await read<Page<Item>>([id, "resources"], filter) };
    }
    if (loc.part === "history") return { history: await read<Page<Version>>([id, "history"]) };
    return {};
  };
  const [status, data] = await Promise.all([source, rest()]);
  return { source: status, ...data };
}
const pretty = (data: unknown) => JSON.stringify(data, null, 2);
const added = <T>(items: T[], k: T, value: boolean) =>
  value ? [...new Set([...items, k])] : items.filter((x) => x !== k);
const defaultLimit: Limit = { sharing: "private", trustedChannels: [] };
const kindOf = (e: Endpoint) => (e.endpoint.transport === "stdio" ? e.endpoint.command : e.endpoint.url);
const modes: Access[] = ["disabled", "ask", "allow"];
const nothing: Preferences = { inherit: [], overrides: {} };
/** Past this many pairs of lines a comparison would hold the screen: both texts are shown whole instead. */
const DIFF_PAIRS = 2_000_000;
const SEARCH_AFTER = 5;
const PAGE = 30;
const SECRET_MS = 120_000;
const COPIED_MS = 2_000;
const TYPING_MS = 300;

/**
 * What an agent may do with a resource under these preferences, saved or not: its own setting, else its type's when that
 * is included, else nothing. As the server works it out (`effective` in the engine's bindings).
 */
export const accessOf = (
  { inherit, overrides }: Preferences,
  { resourceId, kind }: Pick<Item, "resourceId" | "kind">,
  external: boolean,
): Access => {
  const own = overrides[resourceId];
  if (external) return own?.external ? own.mode : "disabled";
  return own?.mode ?? (kind !== "mcp-server" && inherit.includes(kind) ? "allow" : "disabled");
};

/** The file a person edits in an independent copy, or a server's definition. */
const contentOf = (d: (Item & Detail) | undefined) =>
  !d?.spec
    ? ""
    : d.kind === "mcp-server"
      ? pretty(d.spec)
      : (d.files?.find((f) => f.path === (d.kind === "skill" ? "SKILL.md" : "INSTRUCTIONS.md"))?.content ?? "");

/** The last deadline that has passed on this page. A single timer wakes at the next one,
 * even if several plans and a credential are visible. No polling or reloading an unsaved form. */
function useExpiredThrough(expiresAt?: string, pending?: Status["pending"]) {
  const clock = useMemo(() => {
    const ends = pending?.map((plan) => Date.parse(plan.expiresAt)) ?? [];
    if (expiresAt) ends.push(Date.parse(expiresAt));
    const deadlines = ends.filter(Number.isFinite).sort((a, b) => a - b);
    const read = () => {
      const now = Date.now();
      return deadlines.findLast((end) => end <= now) ?? -Infinity;
    };
    const subscribe = (changed: () => void) => {
      let timer: ReturnType<typeof setTimeout>;
      const wait = () => {
        const now = Date.now();
        const next = deadlines.find((end) => end > now);
        if (next === undefined) return;
        // A credential can outlast the longest timeout. Recheck also covers early or delayed timers.
        timer = setTimeout(
          () => {
            wait();
            changed();
          },
          Math.min(next - now, 2_147_483_647),
        );
      };
      wait();
      return () => clearTimeout(timer);
    };
    return { read, subscribe };
  }, [expiresAt, pending]);
  return useSyncExternalStore(clock.subscribe, clock.read, clock.read);
}

// The owner screens share all state transitions. There are no background reads of a skill's files,
// speculative starts of local commands or persisted query-cache entries for credential responses.
export function useConfigurationEditor(options: Options) {
  const { orgId, language } = options;
  const t = sourceText(language);
  const { configuration: request } = useApi();
  const channels = useChannels(orgId).data?.filter((c) => c.isMember) ?? [];
  const [scope, setScope] = useState<SourceScope>(options.scope ?? "personal");
  const [targetAgent, setTargetAgent] = useState(options.agentId);
  const lastLink = useRef(options.agentId);
  const [loc, setLoc] = useState<Location>({});

  const [view, setView] = useState<View>();
  const [waiting, setWaiting] = useState(true);
  /** The action under way, by its label. */
  const [doing, setDoing] = useState("");
  const [failure, setFailure] = useState<{ error?: unknown; text?: string; load: boolean }>();
  const [notice, tell] = useState("");
  const [alert, setAlert] = useState<SourceAlert>();
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState("");
  const [secretSaved, setSecretSaved] = useState(false);
  const [filter, setFilter] = useState<Query>({});
  const [term, search] = useState("");
  const [accessFilter, filterAccess] = useState<AccessFilter>("all");
  const [draft, setDraft] = useState("");
  const [chosen, setChosen] = useState(initialScopes);
  const [days, setDays] = useState(initialDays);
  const [sharing, setSharing] = useState<Limit>(defaultLimit);
  const [prefs, setPrefs] = useState<Preferences>(nothing);
  const [tools, setTools] = useState<Tool[]>();
  const [editor, edit] = useState("");
  const [visible, setVisible] = useState(PAGE);
  const [vault, setVault] = useState("");
  /** The form was sent and the server's own copy is on its way: nothing in it is unsaved. */
  const [sent, setSent] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  const generation = useRef(0);
  /** The next answer leaves the form as the person has it (a switch beside it was what changed). */
  const keepForm = useRef(false);
  /** How each list was left, to find it the same on the way back. */
  const trail = useRef<Visit[]>([]);
  const returning = useRef<CatalogReturn | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const order = ++generation.current;
    const at = keyOf(loc);
    const query = stable(filter);
    setWaiting(true);
    setFailure(undefined);
    fetchView(request, orgId, loc, controller.signal, filter, returning.current).then(
      (next) => {
        if (controller.signal.aborted || order !== generation.current) return;
        returning.current = undefined;
        setView((now) => ({ list: now?.list, ...next, at, query }));
        setWaiting(false);
        setSent(false);
        if (keepForm.current) {
          keepForm.current = false;
          return;
        }
        setPrefs(next.binding?.preferences ?? nothing);
        setSharing(next.source?.policy ?? defaultLimit);
        if (loc.credential) {
          setChosen(next.source?.credential?.scopes ?? initialScopes);
          setDays(initialDays);
        }
        if (loc.part === "settings") setDraft(next.source?.name ?? "");
        edit(contentOf(next.detail));
      },
      (error: unknown) => {
        if (controller.signal.aborted || order !== generation.current) return;
        returning.current = undefined;
        keepForm.current = false;
        setWaiting(false);
        setFailure({ error, load: true });
        // What is gone, or no longer this person's to see, does not stay on screen.
        if (isGone(error) || errorCode(error) === "not_allowed" || (error as { status?: number })?.status === 403) {
          trail.current = [];
          setView(undefined);
        }
      },
    );
    return () => controller.abort();
  }, [filter, orgId, request, loc]);
  // The library is searched on the server, once the person stops typing.
  const searches = loc.part === "resources" && !loc.resource;
  useEffect(() => {
    if (!searches) return;
    const q = term.trim().slice(0, 120) || undefined;
    const timer = setTimeout(() => setFilter((now) => (now.q === q ? now : { ...now, q })), TYPING_MS);
    return () => clearTimeout(timer);
  }, [term, searches]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const id = loc.id ?? "";
  const at = keyOf(loc);
  const settled = view?.at === at;
  const plain = !loc.review && !loc.disconnect && !loc.credential;
  // The library and a source's overview were read with the page before: they show at once and are read again.
  const known =
    !view?.stale &&
    (!id ? !!view?.list : plain && (loc.part ?? "overview") === "overview" ? view?.source?.id === id : false);
  const ready = settled || known;
  const source = view?.source?.id === id ? view.source : undefined;
  const s = source;
  const disconnected = !!s?.disconnectedAt;
  const baseRevision = s?.revision ?? 0;
  const busy = !!doing;

  const inSettings = loc.part === "settings" && plain;
  const inOverview = plain && (loc.part ?? "overview") === "overview" && !disconnected;
  const expiredThrough = useExpiredThrough(
    inOverview || inSettings ? s?.credential?.expiresAt : view?.review?.expiresAt,
    inOverview ? s?.pending : undefined,
  );
  useEffect(() => {
    if (!busy && alert?.expiresAt && Date.parse(alert.expiresAt) <= expiredThrough) setAlert(undefined);
  }, [alert, busy, expiredThrough]);
  const settingsChanged =
    inSettings && settled && !!s && (s.name !== draft.trim() || stable(s.policy) !== stable(sharing));
  const prefsChanged = !!loc.agent && !!view?.binding && stable(view.binding.preferences) !== stable(prefs);
  const contentChanged = !!loc.edit && settled && editor !== contentOf(view?.detail);
  const named = (!!loc.create || !!loc.detach) && !!draft.trim();
  const credentialChanged =
    !!loc.credential &&
    !secret &&
    settled &&
    (days !== initialDays || stable(chosen) !== stable(s?.credential?.scopes ?? initialScopes));
  const dirty = !sent && (settingsChanged || prefsChanged || contentChanged || named || credentialChanged);

  const go = (next: Location, { stale = false, left }: { stale?: boolean; left?: Omit<Visit, "at"> } = {}) => {
    ++generation.current;
    returning.current = left?.catalog;
    keepForm.current = false;
    setWaiting(true);
    setView((now) => {
      if (!now) return now;
      const same = !!next.id && now.source?.id === next.id;
      return { at: "", query: "", stale, list: stale ? undefined : now.list, source: same ? now.source : undefined };
    });
    setFailure(undefined);
    setSecret("");
    setSecretSaved(false);
    setCopied("");
    setAlert(undefined);
    tell("");
    setTools(undefined);
    setVault("");
    setDraft("");
    setSent(false);
    setFilter(left?.query ?? {});
    search(left?.typed ?? "");
    filterAccess(left?.access ?? "all");
    setVisible(left?.shown ?? PAGE);
    setLoc(next);
  };
  /** A page under this one: this one is found as it was left. */
  const deeper = (next: Location) => {
    const catalog =
      view?.catalog && view.query === stable(filter) && s
        ? { org: orgId, source: s.id, revision: s.revision, query: view.query, page: view.catalog }
        : undefined;
    trail.current.push({ at, query: filter, typed: term, shown: visible, access: accessFilter, catalog });
    go(next);
  };
  const returnTo = (next: Location) => {
    const index = trail.current.findLastIndex((entry) => entry.at === keyOf(next));
    const left = index < 0 ? undefined : trail.current[index];
    trail.current = trail.current.slice(0, Math.max(0, index));
    go(next, { left });
  };
  const reload = () => {
    setTools(undefined);
    setVault("");
    setLoc((current) => ({ ...current }));
  };
  // A credential leaves the screen by itself, on a page that says so and never on a form that looks like nothing was made.
  const expire = useRef(() => {});
  expire.current = () => {
    go({ id, part: "settings" });
    tell(t("secretHidden"));
  };
  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(() => expire.current(), SECRET_MS);
    return () => clearTimeout(timer);
  }, [secret]);

  /** Goes on with `then`, after asking when it would lose what was written or a credential nobody copied. */
  const leave = (then: () => void) => {
    if (running.current) return;
    const go = () => {
      setAlert(undefined);
      then();
    };
    if (secret && !secretSaved)
      setAlert({
        title: t("leaveSecret"),
        message: t("leaveSecretHelp"),
        action: t("leave"),
        cancel: t("stay"),
        danger: true,
        run: go,
      });
    else if (dirty)
      setAlert({
        title: t("discardTitle"),
        message: t("discardHelp"),
        action: t("discard"),
        cancel: t("keep"),
        danger: true,
        run: go,
      });
    else then();
  };
  const refresh = () => leave(reload);

  // Expo can reuse the same screen for a second agent link. Keep its target separate from the
  // one being edited until the person has agreed to leave. A cancelled link must not reappear.
  const followLink = useEffectEvent((next: string | undefined) => {
    if (!next) {
      setTargetAgent(undefined);
      return;
    }
    leave(() => {
      setTargetAgent(next);
      setScope("personal");
      trail.current = [];
      go(loc.agent && s?.scope === "personal" && !s.disconnectedAt ? { id, part: "agents", agent: next } : {});
    });
  });
  useEffect(() => {
    if (lastLink.current === options.agentId || busy || alert) return;
    lastLink.current = options.agentId;
    followLink(options.agentId);
  }, [options.agentId, busy, alert]);

  const run = async (name: string, op: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setDoing(name);
    tell("");
    setFailure(undefined);
    try {
      await op();
    } catch (error) {
      if (alive.current) setFailure({ error, load: false });
    } finally {
      running.current = false;
      if (alive.current) {
        setDoing("");
        setAlert(undefined);
      }
    }
  };
  type Method = "POST" | "PATCH" | "DELETE" | "PUT";
  const post = <T>(path: string[], json: unknown, method: Method = "POST") =>
    request<T>(orgId, [id, ...path], { method, json });
  const save = (
    name: string,
    path: string[],
    json: unknown,
    method: Method,
    { to, keep = false, done = "saved" }: { to?: Location; keep?: boolean; done?: SourceWord } = {},
  ) =>
    void run(name, async () => {
      await post(path, json, method);
      if (!alive.current) return;
      if (to) go(to, { stale: true });
      else {
        keepForm.current = keep;
        if (!keep) setSent(true);
        // The library read before this change would say the old name or state.
        setView((now) => now && { ...now, list: undefined });
        reload();
      }
      options.say(t(done));
    });
  const stamp = (iso: string) => new Date(iso).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" });
  const past = (iso: string) => Date.parse(iso) <= expiredThrough;
  const show = (v: SourceWord) => t(v);
  const line = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

  const groups: SourceGroup[] = [];
  const group = (title: string, ...rows: SourceControl[]) => {
    groups.push({ title, rows });
    return rows;
  };
  const action = (
    label: string,
    press: () => void,
    { disabled = false, ...props }: Partial<Omit<SourceAction, "type" | "label" | "press">> = {},
  ): SourceAction => ({
    type: "action",
    label,
    press,
    disabled: disabled || (busy && doing !== label),
    loading: doing === label,
    ...props,
  });
  let footer: { note?: string; actions: SourceAction[] } | undefined;
  const primary = (label: string, press: () => void, disabled = false) =>
    action(label, press, { primary: true, disabled: disabled || waiting });
  const caution =
    (
      title: string,
      message: string,
      run: () => void,
      { danger = true, detail, expiresAt }: { danger?: boolean; detail?: string; expiresAt?: string } = {},
    ) =>
    () =>
      setAlert({
        title,
        message,
        detail,
        action: title,
        cancel: t("cancel"),
        danger,
        expiresAt,
        run: () => {
          // A native system question can still be on screen after the plan expired.
          if (expiresAt && Date.parse(expiresAt) <= Date.now()) setAlert(undefined);
          else run();
        },
      });
  const note = (label: string, tone?: "warn" | "danger", then?: SourceAction): SourceControl => ({
    type: "note",
    label,
    tone,
    action: then,
  });
  const code = (label: string, value: string, folded = false): SourceControl => ({
    type: "code",
    label,
    value,
    folded,
  });
  const field = (
    label: string,
    value: string,
    change: (s: string) => void,
    props: Partial<Omit<Extract<SourceControl, { type: "field" }>, "type" | "label" | "value" | "change">> = {},
  ): SourceControl => ({ type: "field", label, value, change, ...props });
  const find = (): SourceControl => ({ type: "filter", label: t("search"), value: term, change: search, choices: [] });
  const check = (label: string, value: boolean, change: (on: boolean) => void, hint?: string): SourceControl => ({
    type: "check",
    label,
    value,
    change,
    hint,
  });
  function pick<T extends string>(
    label: string,
    values: readonly T[],
    value: T,
    change: (v: T) => void,
    word: (v: T) => string,
    compact = false,
  ): SourceChoice {
    return {
      type: "choose",
      label,
      options: values.map((v) => ({ key: v, label: word(v) })),
      value,
      compact,
      change: (v) => {
        const next = values.find((x) => x === v);
        if (next !== undefined) change(next);
      },
    };
  }
  const includes = (...args: string[]) => args.join(" ").toLowerCase().includes(term.trim().toLowerCase());
  const noMatch = (clear = () => search("")): SourceControl => ({
    type: "empty",
    label: t("noMatch"),
    hint: t("noMatchHelp"),
    action: action(t("clear"), clear),
  });
  const copyable = (label: string, value: string, hidden = false): SourceControl => ({
    type: "copy",
    label,
    value,
    secret: hidden,
    copied: copied === value,
    press: () => {
      const order = generation.current;
      void options.copy(value, hidden).then(
        () => {
          if (!alive.current || generation.current !== order) return;
          setCopied(value);
          if (hidden) setSecretSaved(true);
          setFailure(undefined);
        },
        () => {
          if (alive.current && generation.current === order) setFailure({ text: t("copyFailed"), load: false });
        },
      );
    },
  });
  const stateOf = (v: Source): SourceState =>
    v.disconnectedAt
      ? { label: t("disconnected"), tone: "neutral", icon: "block" }
      : v.enabled
        ? { label: t("active"), tone: "done", icon: "check" }
        : { label: t("paused"), tone: "neutral", icon: "pause" };
  const controlsFor = (
    policy: Limit | undefined,
    change: (limit: Limit | undefined) => void,
    inherit: boolean,
  ): SourceControl[] => {
    const choices: ("inherit" | Sharing)[] = inherit
      ? ["inherit", "private", "ask", "trusted", "anywhere"]
      : ["private", "ask", "trusted", "anywhere"];
    const selected = policy?.sharing ?? (inherit ? "inherit" : "private");
    const rows: SourceControl[] = [
      pick(
        t("sourcePolicy"),
        choices,
        selected,
        (v) => change(v === "inherit" ? undefined : { sharing: v, trustedChannels: policy?.trustedChannels ?? [] }),
        show,
      ),
    ];
    if (policy?.sharing === "trusted") {
      if (!channels.length) rows.push(note(t("none")));
      for (const c of channels)
        rows.push(
          check("#" + c.name, policy.trustedChannels.includes(c.id), (on) =>
            change({ ...policy, trustedChannels: added(policy.trustedChannels, c.id, on) }),
          ),
        );
    }
    return rows;
  };
  const sizeOf = (bytes: number | undefined) => formatBytes(language, bytes ?? 0);
  const showCompare = ({ before, after }: Preview) => {
    const files = (d: Detail | null) => new Map((d?.files ?? []).map((f) => [f.path, f.content ?? sizeOf(f.bytes)]));
    const was = files(before);
    const will = files(after);
    const rows: SourceControl[] = [];
    const add = (label: string, a: string | undefined, b: string | undefined) => {
      if (a === b) {
        rows.push(code(line(label, t("unchanged")), a ?? "", true));
        return;
      }
      const from = a === undefined ? [] : a.split("\n");
      const to = b === undefined ? [] : b.split("\n");
      if (from.length * to.length <= DIFF_PAIRS)
        rows.push({ type: "diff", label, lines: diffLines(from, to), added: t("added"), removed: t("removed") });
      else rows.push(code(line(label, t("current")), a ?? ""), code(line(label, t("updates")), b ?? ""));
    };
    for (const path of new Set([...was.keys(), ...will.keys()])) add(path, was.get(path), will.get(path));
    if (before?.spec || after?.spec)
      add(t("definition"), before?.spec && pretty(before.spec), after?.spec && pretty(after.spec));
    group("", ...(rows.length ? rows : [note(t("none"))]));
  };

  const page = (part: Part): Location => ({
    id,
    part,
    ...(part === "agents" && targetAgent ? { agent: targetAgent } : {}),
  });
  const overview: Location = { id, part: "overview" };
  const home = (next: Source) => {
    const agent = targetAgent && !next.disconnectedAt ? targetAgent : undefined;
    trail.current = [];
    deeper(agent ? { id: next.id, part: "agents", agent } : { id: next.id, part: "overview" });
  };
  const above = (): Location =>
    loc.ref
      ? { id, review: loc.review }
      : loc.review
        ? overview
        : loc.detach || loc.edit
          ? { id, part: loc.part, resource: loc.resource }
          : loc.resource
            ? { id, part: loc.part, agent: loc.agent }
            : loc.agent
              ? { id, part: "agents" }
              : loc.credential || loc.disconnect
                ? { id, part: "settings" }
                : {};
  const current: Part = loc.review
    ? "overview"
    : loc.credential || loc.disconnect
      ? "settings"
      : (loc.part ?? "overview");
  const agentName = view?.agents?.find((a) => a.id === loc.agent)?.name;
  const heading = secret
    ? t("credentials")
    : loc.create
      ? t("newSource")
      : loc.ref
        ? loc.ref.slice(loc.ref.indexOf(":") + 1)
        : loc.review
          ? t("review")
          : loc.disconnect
            ? t("disconnect")
            : loc.credential
              ? t(s?.credential ? "rotate" : "issue")
              : loc.detach
                ? t("detach")
                : loc.edit
                  ? t("content")
                  : loc.resource
                    ? (view?.detail?.name ??
                      view?.binding?.resources.find((r) => r.resourceId === loc.resource)?.name ??
                      loc.label ??
                      t("resources"))
                    : loc.agent
                      ? (loc.label ?? agentName ?? t("agents"))
                      : id
                        ? t(current)
                        : t("library");
  const text = failure
    ? (failure.text ?? sourceError(language, errorCode(failure.error)) ?? options.error(failure.error))
    : "";
  const outdated = errorCode(failure?.error) === "stale_revision";
  const openCreate = () => deeper({ create: true });
  const skillCopy = loc.detach && view?.detail?.kind === "skill";
  const validName = skillCopy
    ? draft.trim().length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draft.trim())
    : !!draft.trim() && draft.trim().length <= 120 && !/[\r\n\t]/.test(draft.trim());
  const nameField = (change: (name: string) => void) =>
    field(t("name"), draft, change, {
      error: draft && !validName ? t(skillCopy ? "skillNameError" : "nameError") : undefined,
    });
  const mine: SourceScope = view?.list?.canManageWorkspace ? scope : "personal";
  const result = () => ({
    /** The open source's name, as soon as it is known. */
    source: s?.name ?? view?.list?.sources.find((v) => v.id === id)?.name,
    inside: !!id,
    /** A page opened from one of the source's own, which its tab does not name. */
    under: !!(secret || loc.review || loc.disconnect || loc.credential || loc.resource || loc.agent),
    /** A page's own key: a new one starts at its top. */
    at: at + (secret ? "secret" : ""),
    heading,
    description: id ? undefined : loc.create ? t("createHelp") : t("description"),
    groups,
    footer,
    /** Nothing of this page has been read yet. */
    loading: waiting && !ready,
    /** What is shown is being read again. */
    refreshing: waiting && ready,
    /** A pending read will replace these fields. Keep them visible without accepting an edit that would be lost. */
    locked: busy || (waiting && !!(loc.agent || loc.edit || loc.part === "settings")),
    busy,
    alert,
    cancel: () => {
      if (!running.current) setAlert(undefined);
    },
    back: id || loc.create ? { press: () => leave(() => returnTo(above())) } : undefined,
    add:
      !id && !loc.create && ready && view?.list?.available && view.list.sources.some((item) => item.scope === mine)
        ? action(t("newSource"), openCreate)
        : undefined,
    refresh: secret || loc.create ? undefined : refresh,
    leave,
    /** Leaving now would lose something: what holds the screen asks first. */
    guarded: busy || dirty || (!!secret && !secretSaved),
    /** Nothing could be shown: why, and the way to try again. */
    failed: failure?.load && !ready ? { text, retry: reload } : undefined,
    /** Something went wrong over what is shown. */
    problem:
      failure && (ready || !failure.load)
        ? {
            text,
            action: failure.load ? action(t("retry"), refresh) : outdated ? action(t("refresh"), refresh) : undefined,
          }
        : undefined,
    notice,
    tabs: id
      ? (["overview", "resources", "agents", "history", "settings"] as const)
          .filter((k) => !disconnected || k === "overview" || k === "history")
          .map((k) => ({
            key: k,
            label: t(k),
            current: k === current,
            select: () => {
              // The open tab again: from a page under it, back to its first one.
              if (k === current && at === keyOf(page(k))) return;
              leave(() => {
                trail.current = trail.current.slice(0, 1);
                go(page(k));
              });
            },
          }))
      : [],
  });
  if (!view || !ready) return result();
  if (secret) {
    group("", note(t("onlyOnce"), "warn"), copyable(t("credentials"), secret, true));
    footer = { actions: [action(t("done"), () => leave(() => go({ id, part: "settings" })), { primary: true })] };
    return result();
  }
  if (loc.create) {
    const { list } = view;
    const rows = group("");
    if (list?.canManageWorkspace)
      rows.push(pick(t("scope"), ["personal", "workspace"] as const, scope, setScope, show, true));
    rows.push(nameField(setDraft));
    footer = {
      actions: [
        action(t("cancel"), () => leave(() => returnTo({}))),
        action(
          t("create"),
          () =>
            void run(t("create"), async () => {
              const created = await request<Source>(orgId, [], {
                method: "POST",
                json: { scope: list?.canManageWorkspace ? scope : "personal", name: draft.trim() },
              });
              if (!alive.current) return;
              trail.current = [];
              go({ id: created.id, part: "overview" }, { stale: true });
              options.say(t("saved"));
            }),
          { primary: true, disabled: !validName || !list?.available },
        ),
      ],
    };
    return result();
  }
  if (!id) {
    const list = view.list;
    if (!list) return result();
    const rows = group("");
    if (!list.available) rows.push(note(t("disabledServer"), "warn"));
    if (list.canManageWorkspace)
      rows.push(pick(t("scope"), ["personal", "workspace"] as const, scope, setScope, show, true));
    const items = list.sources.filter((i) => i.scope === mine);
    if (items.length > SEARCH_AFTER) rows.push(find());
    const found = items.length > SEARCH_AFTER ? items.filter((i) => includes(i.name, i.id)) : items;
    for (const v of found)
      rows.push({
        type: "open",
        label: v.name,
        hint: line(t(v.kind), v.kind === "push" && !v.lastSyncAt ? t("never") : t("revision") + " " + v.revision),
        state: stateOf(v),
        press: () => home(v),
      });
    if (!items.length)
      rows.push({
        type: "empty",
        label: t(mine === "workspace" ? "emptyWorkspace" : "empty"),
        action: list.available ? action(t("newSource"), openCreate, { primary: !list.sources.length }) : undefined,
      });
    else if (!found.length) rows.push(noMatch());
    return result();
  }
  if (!s) return result();

  if (loc.ref) {
    if (view.compare) showCompare(view.compare);
  } else if (loc.review) {
    const p = view.review;
    if (!p) return result();
    const late = past(p.expiresAt);
    const nameOf = (r: Ref) => r.kind + ":" + r.id;
    const flagged = new Set(p.requiredApprovals.map(nameOf));
    const clashing = new Set(p.conflicts.map(nameOf));
    const invalid = new Set(p.conflicts.filter((r) => r.reason === "invalid_skill_name").map(nameOf));
    const state: SourceState = late
      ? { label: t("expiredState"), tone: "danger", icon: "clock" }
      : p.approved
        ? { label: t("approvedState"), tone: "done", icon: "check" }
        : p.conflicts.length
          ? { label: t("nameProblems"), tone: "danger", icon: "alert" }
          : p.requiredApprovals.length
            ? { label: t("requiredApprovals"), tone: "waiting", icon: "alert" }
            : { label: t("pending"), tone: "neutral" };
    const rows = group("", {
      type: "facts",
      label: t("review"),
      facts: [
        { label: t("status"), value: state.label, state },
        { label: t("revision"), value: p.revision },
        { label: t("expires"), value: stamp(p.expiresAt) },
      ],
    });
    if (late) rows.push(note(t("expired"), "danger"));
    if (p.missingBlobs.length) rows.push(note(t("missing"), "warn"));
    if (p.conflicts.some((r) => r.reason !== "invalid_skill_name")) rows.push(note(t("conflicts"), "danger"));
    if (invalid.size) rows.push(note(t("skillNameError"), "danger"));
    if (p.approved && !late) rows.push(note(t("approved")));
    else if (!p.requiredApprovals.length && !p.conflicts.length && !late) rows.push(note(t("noApproval")));
    // Each resource once, under what happens to it, with what holds it said on its own row.
    const seen = new Set<string>();
    for (const name of ["creates", "updates", "retirements", "conflicts", "requiredApprovals", "unchanged"] as const) {
      const items = p[name].filter((r) => {
        if (seen.has(nameOf(r))) return false;
        seen.add(nameOf(r));
        return true;
      });
      if (!items.length) continue;
      const list = group(
        line(t(name), String(items.length)),
        ...items.map((r): SourceControl => {
          return {
            type: "open",
            label: r.id,
            hint: t(r.kind),
            state: clashing.has(nameOf(r))
              ? { label: t(invalid.has(nameOf(r)) ? "invalidName" : "conflict_name"), tone: "danger", icon: "alert" }
              : flagged.has(nameOf(r)) && !p.approved
                ? { label: t("requiredApprovals"), tone: "waiting", icon: "alert" }
                : undefined,
            press: () => deeper({ id, review: loc.review, ref: nameOf(r) }),
          };
        }),
      );
      const last = groups.at(-1);
      if (name === "unchanged" && last?.rows === list) last.end = "";
    }
    group("", copyable(t("digest"), p.manifestDigest));
    const blocked = !!(p.missingBlobs.length || p.conflicts.length || late);
    const decline = action(
      t("decline"),
      caution(t("decline"), t("declineHelp"), () =>
        save(t("decline"), ["plans", p.planId], undefined, "DELETE", { to: overview, done: "declinedDone" }),
      ),
      { danger: true },
    );
    const mayApprove = !p.approved && p.requiredApprovals.length > 0;
    footer = {
      note: mayApprove && blocked && !late ? t("approveBlocked") : undefined,
      actions: mayApprove
        ? [
            decline,
            primary(
              t("approve"),
              caution(
                t("approve"),
                t("approveHelp"),
                () =>
                  save(t("approve"), ["review"], { planId: p.planId, manifestDigest: p.manifestDigest }, "POST", {
                    to: overview,
                    done: "approvedDone",
                  }),
                { danger: false, detail: p.revision + "\n" + p.manifestDigest, expiresAt: p.expiresAt },
              ),
              blocked,
            ),
          ]
        : [decline],
    };
  } else if (loc.disconnect) {
    const impact = view.impact;
    if (!impact) return result();
    const affected = (view.agents ?? []).filter((a) => impact.agents.includes(a.id));
    group("", note(t("impact"), "warn"), {
      type: "facts",
      label: t("disconnect"),
      facts: [
        { label: t("resources"), value: String(impact.resources) },
        { label: t("agents"), value: String(impact.agents.length) },
      ],
    });
    group(
      t("affected"),
      ...(affected.length
        ? affected.map((a): SourceControl => ({ type: "entry", label: a.name, hint: "@" + a.handle }))
        : [note(impact.agents.length ? String(impact.agents.length) : t("noAffected"))]),
    );
    footer = {
      actions: [
        action(t("cancel"), () => returnTo(above())),
        action(
          t("disconnect"),
          caution(
            t("disconnect"),
            t("disconnectConfirm"),
            () =>
              save(t("disconnect"), [], { baseRevision: impact.revision, confirm: true }, "DELETE", {
                to: {},
                done: "disconnectedDone",
              }),
            { detail: s.name },
          ),
          { danger: true, disabled: waiting },
        ),
      ],
    };
  } else if (loc.credential) {
    const whole = /^([1-9]|[1-8][0-9]|90)$/.test(days.trim());
    const rows = group("");
    if (s.credential) rows.push(note(t("rotateHelp"), "warn"));
    rows.push(
      field(t("days"), days, setDays, {
        numeric: true,
        hint: t("daysHelp"),
        error: whole ? undefined : t("daysError"),
      }),
    );
    group(
      t("permissions"),
      ...permissions.map((key) => check(t(key), chosen.includes(key), (on) => setChosen(added(chosen, key, on)))),
    );
    const name = t(s.credential ? "rotate" : "issue");
    const issue = () =>
      void run(name, async () => {
        const data = await post<{ token: string }>(["credentials"], { scopes: chosen, days: Number(days) });
        if (!alive.current) return;
        setSecretSaved(false);
        setSecret(data.token);
      });
    footer = {
      note: chosen.length ? undefined : t("permissionsRequired"),
      actions: [
        action(t("cancel"), () => leave(() => returnTo(above()))),
        primary(name, s.credential ? caution(name, t("rotateHelp"), issue) : issue, !chosen.length || !whole),
      ],
    };
  } else if (loc.part === "settings") {
    const touch =
      <T>(set: (v: T) => void) =>
      (v: T) => {
        setSent(false);
        set(v);
      };
    group("", nameField(touch(setDraft)));
    if (s.scope === "personal")
      group(
        "",
        ...controlsFor(
          sharing,
          touch((v: Limit | undefined) => setSharing(v ?? defaultLimit)),
          false,
        ),
        note(t("sharingHelp")),
      );
    const toggle = t(s.enabled ? "pause" : "resume");
    group(t("sync_access"), {
      ...action(toggle, () => save(toggle, [], { enabled: !s.enabled }, "PATCH", { keep: true }), {
        disabled: waiting,
      }),
      hint: t("pauseHelp"),
    });
    if (s.kind === "push") {
      const creds = group(t("credentials"));
      const old = !!s.credential?.expiresAt && past(s.credential.expiresAt);
      if (s.credential) {
        creds.push({
          type: "facts",
          label: t("credentials"),
          facts: [
            {
              label: t("status"),
              value: t(old ? "expiredState" : "active"),
              state: old
                ? { label: t("expiredState"), tone: "danger", icon: "clock" }
                : { label: t("active"), tone: "done", icon: "check" },
            },
            ...(s.credential.expiresAt ? [{ label: t("expires"), value: stamp(s.credential.expiresAt) }] : []),
            { label: t("permissions"), value: s.credential.scopes.map(show).join(", ") },
          ],
        });
        if (old) creds.push(note(t("credentialExpired"), "warn"));
      } else creds.push(note(t("noCredential")));
      creds.push(
        action(t(s.credential ? "rotate" : "issue"), () =>
          leave(() => deeper({ id, part: "settings", credential: true })),
        ),
      );
      if (s.credential)
        creds.push(
          action(
            t("revoke"),
            caution(t("revoke"), t("rotateHelp"), () =>
              save(t("revoke"), ["credentials"], undefined, "DELETE", { keep: true, done: "revokedDone" }),
            ),
            { danger: true, disabled: waiting },
          ),
        );
    }
    group(t("disconnect"), {
      ...action(t("disconnect"), () => leave(() => deeper({ id, part: "settings", disconnect: true })), {
        danger: true,
      }),
      hint: t("disconnectHelp"),
    });
    footer = {
      actions: [
        primary(
          t("save"),
          () =>
            save(
              t("save"),
              [],
              { name: draft.trim(), ...(stable(s.policy) !== stable(sharing) ? { policy: sharing } : {}) },
              "PATCH",
            ),
          !validName || !dirty,
        ),
      ],
    };
  } else if (loc.detach) {
    const d = view.detail;
    if (!d) return result();
    group("", note(t("detachHelp")), nameField(setDraft));
    footer = {
      actions: [
        action(t("cancel"), () => leave(() => returnTo(above()))),
        primary(
          t("detach"),
          () =>
            void run(t("detach"), async () => {
              const created = await post<{ id: string }>(["copy"], {
                resourceId: d.resourceId,
                baseRevision,
                name: draft.trim(),
              });
              if (!alive.current) return;
              trail.current = [];
              go({ id: created.id, part: "overview" }, { stale: true });
              options.say(t("saved"));
            }),
          !validName,
        ),
      ],
    };
  } else if (loc.edit) {
    const d = view.detail;
    if (!d) return result();
    group(
      "",
      field(
        d.kind === "mcp-server" ? t("definition") : d.kind === "skill" ? "SKILL.md" : "INSTRUCTIONS.md",
        editor,
        (v) => {
          setSent(false);
          edit(v);
        },
        { multiline: true },
      ),
    );
    footer = {
      actions: [
        action(t("cancel"), () => leave(() => returnTo(above()))),
        primary(
          t("save"),
          caution(
            t("save"),
            t("rollbackHelp"),
            () => save(t("save"), ["copy"], { content: editor, confirm: true, baseRevision }, "PUT"),
            { danger: false, detail: d.name },
          ),
          !editor.trim() || !dirty,
        ),
      ],
    };
  } else if (loc.part === "resources" && loc.resource) {
    const d = view.detail;
    if (!d) return result();
    const rows = group("", {
      type: "facts",
      label: d.name,
      facts: [
        {
          label: t("status"),
          value: t(d.state),
          state:
            d.state === "active"
              ? { label: t("active"), tone: "done", icon: "check" }
              : { label: t("retired"), tone: "neutral", icon: "block" },
        },
        { label: t("kind"), value: t(d.kind) },
        { label: t("version"), value: String(d.version) },
      ],
    });
    if (d.description) rows.push(note(d.description));
    if (d.state !== "active") {
      rows.push(note(t("retiredHelp"), "warn"));
      return result();
    }
    const files = d.files ?? [];
    if (files.length) group(t("files"), ...files.map((f, i) => code(f.path, f.content ?? sizeOf(f.bytes), i > 0)));
    group(
      "",
      code(t("requirements"), pretty(d.requirements), true),
      ...(d.spec ? [code(t("definition"), pretty(d.spec), files.length > 0)] : []),
    );
    const under = (extra: Location) => deeper({ id, part: "resources", resource: d.resourceId, ...extra });
    const copyRows = group(t("copy"));
    if (s.kind === "copy" && options.advanced && d.spec)
      copyRows.push({ type: "open", label: t("content"), press: () => under({ edit: true }) });
    copyRows.push({ type: "open", label: t("detach"), press: () => under({ detach: true }) });
  } else if (loc.part === "resources") {
    const kind = (filter.kind as Kind | undefined) ?? "all";
    const state = (filter.state as "active" | "retired" | "all" | undefined) ?? "active";
    const rows = group("", {
      type: "filter",
      label: t("search"),
      value: term,
      change: search,
      choices: [
        pick(
          t("kind"),
          ["all", ...kinds] as const,
          kind,
          (v) => setFilter({ ...filter, kind: v === "all" ? undefined : v }),
          show,
        ),
        pick(
          t("state"),
          ["active", "retired", "all"] as const,
          state,
          (v) => setFilter({ ...filter, state: v === "active" ? undefined : v }),
          show,
        ),
      ],
    });
    // After a filter that could not be read, the rows of the one before would stand under the wrong words.
    const catalog = waiting || view.query === stable(filter) ? view.catalog : undefined;
    if (!catalog) return result();
    for (const r of catalog.items)
      rows.push({
        type: "open",
        label: r.name,
        hint: line(t(r.kind), t("version") + " " + r.version, r.description),
        state: r.state === "retired" ? { label: t("retired"), tone: "neutral", icon: "block" } : undefined,
        press: () => deeper({ id, part: "resources", resource: r.resourceId, label: r.name }),
      });
    if (!catalog.items.length)
      rows.push(
        filter.q || filter.kind || filter.state
          ? noMatch(() => {
              search("");
              setFilter({});
            })
          : { type: "empty", label: t("noResources"), hint: s.kind === "push" ? t("noResourcesHelp") : undefined },
      );
    if (catalog.nextCursor != null && view.query === stable(filter))
      rows.push(
        action(t("more"), () => {
          const order = generation.current;
          void run(t("more"), async () => {
            const next = await request<Page<Item>>(orgId, [id, "resources"], {
              query: { ...filter, cursor: catalog.nextCursor ?? undefined },
            });
            if (order !== generation.current) return;
            setView((now) =>
              now?.catalog
                ? { ...now, catalog: { items: [...now.catalog.items, ...next.items], nextCursor: next.nextCursor } }
                : now,
            );
          });
        }),
      );
  } else if (loc.part === "history") {
    const history = view.history;
    if (!history) return result();
    const rows = group("");
    for (const v of history.items) {
      const title = t("revision") + " " + v.revision;
      const changes = (["creates", "updates", "retirements"] as const).filter((k) => v.summary[k]);
      const now = v.revision === baseRevision;
      rows.push({
        type: "entry",
        label: title,
        hint: line(
          v.label,
          stamp(v.createdAt),
          changes.length ? changes.map((k) => t(k) + " " + v.summary[k]).join(", ") : t("unchanged"),
        ),
        state: now ? { label: t("current"), tone: "done", icon: "check" } : undefined,
        action:
          now || disconnected
            ? undefined
            : {
                ...action(
                  t("rollback"),
                  caution(
                    t("rollback"),
                    t("rollbackHelp"),
                    () =>
                      save(t("rollback"), ["rollback"], { baseRevision, revision: v.revision, confirm: true }, "POST", {
                        to: overview,
                        done: "rollbackDone",
                      }),
                    { detail: line(title, v.label) },
                  ),
                  { disabled: waiting },
                ),
                loading: false,
              },
      });
    }
    if (!history.items.length) rows.push({ type: "empty", label: t("noHistory"), hint: t("noHistoryHelp") });
    if (history.nextCursor != null)
      rows.push(
        action(t("more"), () => {
          const order = generation.current;
          void run(t("more"), async () => {
            const next = await request<Page<Version>>(orgId, [id, "history"], {
              query: { cursor: history.nextCursor ?? undefined },
            });
            if (order !== generation.current) return;
            setView((now) =>
              now?.history
                ? { ...now, history: { items: [...now.history.items, ...next.items], nextCursor: next.nextCursor } }
                : now,
            );
          });
        }),
      );
  } else if (loc.part === "agents") {
    const a = view.binding;
    const agent = loc.agent;
    if (!a || !agent) {
      const all = view.agents ?? [];
      const rows = group("");
      if (agent) {
        rows.push({
          type: "empty",
          label: t("agentNotListed"),
          hint: t("agentNotListedHelp"),
          action: all.length ? action(t("otherAgents"), () => returnTo({ id, part: "agents" })) : undefined,
        });
        return result();
      }
      if (all.length) rows.push(note(t("agentsHelp")));
      if (all.length > SEARCH_AFTER) rows.push(find());
      const found = all.length > SEARCH_AFTER ? all.filter((u) => includes(u.name, u.handle)) : all;
      for (const u of found)
        rows.push({
          type: "open",
          label: u.name,
          hint: "@" + u.handle,
          agentId: u.id,
          state: u.external ? { label: t("externalAgent"), tone: "neutral" } : undefined,
          press: () => deeper({ id, part: "agents", agent: u.id, label: u.name }),
        });
      if (!all.length) rows.push({ type: "empty", label: t("noAgents"), hint: t("noAgentsHelp") });
      else if (!found.length) rows.push(noMatch());
      return result();
    }
    const resource = a.resources.find((r) => r.resourceId === loc.resource);
    const change = (next: Preferences) => {
      setSent(false);
      setPrefs(next);
    };
    const savePrefs = () => save(t("save"), ["agents", agent], { baseRevision: a.revision, preferences: prefs }, "PUT");
    const accessWord = (mode: "inherit" | Access) => t(mode === "disabled" ? "noAccess" : mode);
    const accessNow = (r: BindingItem) => accessOf(prefs, r, a.external);
    // What is not saved, or was just now, was never checked against the agent: its old result says nothing about it.
    const changed = (r: BindingItem) =>
      accessNow(r) !== accessOf(a.preferences, r, a.external) ||
      stable(prefs.overrides[r.resourceId]) !== stable(a.preferences.overrides[r.resourceId]);
    const stateIn = (r: BindingItem): SourceState | undefined =>
      changed(r)
        ? sent
          ? undefined
          : { label: t("unsaved"), tone: "waiting", icon: "clock" }
        : s.enabled && r.availability === "available" && accessNow(r) !== "disabled"
          ? { label: t("available"), tone: "done", icon: "check" }
          : undefined;
    const trouble = (r: BindingItem) =>
      changed(r) || accessNow(r) === "disabled" || r.availability === "available" || r.availability === "disabled"
        ? undefined
        : t(r.availability);
    if (!resource) {
      const closed = a.resources.length > 0 && a.resources.every((r) => accessNow(r) === "disabled");
      const top: SourceControl[] = [];
      if (!s.enabled) top.push(note(t("pauseHelp"), "warn"));
      if (dirty) top.push(note(t("accessPending")));
      else if (closed) top.push(note(t(a.external ? "noAccessExternal" : "noAccessHelp"), "warn"));
      if (a.external) top.push(note(t("external")));
      if (top.length) group("", ...top);
      if (!a.external) {
        group(
          t("inheritTitle"),
          ...(["skill", "instructions"] as const).map((k) =>
            check(t(k === "skill" ? "skills" : k), prefs.inherit.includes(k), (on) =>
              change({ ...prefs, inherit: added(prefs.inherit, k, on) }),
            ),
          ),
        );
        const last = groups.at(-1);
        if (last) last.hint = t("inheritHelp");
        footer = { actions: [primary(t("save"), savePrefs, !dirty)] };
      }
      const many = a.resources.length > SEARCH_AFTER;
      const rows = group(many ? line(t("resources"), String(a.resources.length)) : t("resources"));
      let filtered = a.resources;
      if (many) {
        const byState: Record<AccessFilter, BindingItem[]> = {
          all: a.resources,
          noAccess: [],
          available: [],
          needsAttention: [],
          unsaved: [],
        };
        for (const r of a.resources) {
          const status =
            changed(r) && !sent
              ? "unsaved"
              : accessNow(r) === "disabled"
                ? "noAccess"
                : s.enabled && r.availability === "available" && !changed(r)
                  ? "available"
                  : "needsAttention";
          byState[status].push(r);
        }
        const filters: AccessFilter[] = ["all", "available", "noAccess", "needsAttention"];
        if (byState.unsaved.length || accessFilter === "unsaved") filters.push("unsaved");
        rows.push({
          type: "filter",
          label: t("search"),
          value: term,
          change: search,
          choices: [
            pick(t("mode"), filters, accessFilter, filterAccess, (key) => line(t(key), String(byState[key].length))),
          ],
        });
        filtered = byState[accessFilter].filter((r) => includes(r.id, r.name, t(r.kind)));
      }
      for (const r of filtered.slice(0, visible)) {
        const own = !!prefs.overrides[r.resourceId];
        const access = accessNow(r);
        rows.push({
          type: "open",
          label: r.name,
          hint: line(
            t(r.kind),
            t("version") + " " + r.version,
            access !== "disabled" && !own && t("included"),
            trouble(r),
          ),
          value: accessWord(access),
          state: stateIn(r),
          press: () => leave(() => deeper({ id, part: "agents", agent, resource: r.resourceId, label: r.name })),
        });
      }
      if (!a.resources.length)
        rows.push({
          type: "empty",
          label: t("noResources"),
          hint: s.kind === "push" ? t("noResourcesHelp") : undefined,
        });
      else if (!filtered.length)
        rows.push(
          noMatch(() => {
            search("");
            filterAccess("all");
          }),
        );
      if (filtered.length > visible) rows.push(action(t("more"), () => setVisible((x) => x + PAGE)));
      return result();
    }
    const rid = resource.resourceId;
    const explicit = prefs.overrides[rid];
    const chosen: Choice = explicit ?? { mode: accessNow(resource) };
    const update = (next?: Choice) => {
      const overrides = { ...prefs.overrides };
      if (next) overrides[rid] = next;
      else delete overrides[rid];
      change({ ...prefs, overrides });
    };
    const about = group("", {
      type: "facts",
      label: resource.name,
      facts: [
        { label: t("agent"), value: agentName ?? "" },
        { label: t("kind"), value: t(resource.kind) },
        { label: t("version"), value: String(resource.version) },
      ],
    });
    if (resource.description) about.push(note(resource.description));
    const wrong = trouble(resource);
    if (dirty) about.push(note(t("accessPending")));
    else if (wrong) about.push(note(wrong, "warn"));
    if (resource.kind !== "mcp-server") about.push(code(t("requirements"), pretty(resource.requirements), true));
    if (a.external && resource.kind === "mcp-server") {
      about.push(note(t("external"), "warn"));
      return result();
    }
    const modeOptions: ("inherit" | Access)[] =
      resource.kind === "mcp-server" ? modes : a.external ? ["disabled", "allow"] : ["inherit", ...modes];
    const rows = group(
      "",
      pick(
        t("mode"),
        modeOptions,
        explicit?.mode ?? (modeOptions.includes("inherit") ? "inherit" : "disabled"),
        (v) => update(v === "inherit" ? undefined : { ...chosen, mode: v }),
        (v) =>
          v === "inherit"
            ? t("inherit") + ": " + accessWord(accessOf({ ...prefs, overrides: {} }, resource, false))
            : accessWord(v),
        true,
      ),
    );
    const active = explicit && explicit.mode !== "disabled";
    let valid = true;
    if (active && s.scope === "personal")
      rows.push(
        ...controlsFor(explicit.policy, (policy) => update({ ...explicit, policy }), true),
        note(t("sharingHelp")),
      );
    if (a.external && active) {
      rows.push(
        check(t("provider"), !!explicit.external, (on) => update({ ...explicit, external: on })),
        note(t("external")),
      );
      valid = !!explicit.external;
    }
    if (resource.kind === "mcp-server" && active) {
      const endpoints = resource.endpoints;
      const ep = endpoints.find((e) => e.name === chosen.endpoint);
      const link = group(
        t("connection"),
        pick(
          t("server"),
          ["", ...endpoints.map((e) => e.name)],
          chosen.endpoint ?? "",
          (endpoint) => {
            setVault("");
            setTools(undefined);
            update({ mode: chosen.mode, policy: chosen.policy, endpoint: endpoint || undefined });
          },
          (k) => (k ? line(k, kindOf(endpoints.find((e) => e.name === k) as Endpoint)) : t("choose")),
        ),
      );
      valid = !!ep;
      if (ep) {
        const endpoint = ep.endpoint;
        link.push(code(t("definition"), pretty(endpoint), endpoint.transport !== "stdio"));
        if (endpoint.transport === "stdio") {
          const machine = a.machine;
          const eligible = s.scope === "personal" && machine?.online;
          valid = !!eligible && chosen.machineId === machine?.id;
          if (machine && eligible)
            link.push(
              check(
                t("computer"),
                chosen.machineId === machine.id,
                (on) => update({ ...chosen, machineId: on ? machine.id : undefined, tools: undefined }),
                machine.name,
              ),
            );
          else link.push(note(t(machine ? "offline" : "restricted"), "warn"));
          link.push(note(t("localWarning"), "warn"));
          if (valid)
            link.push({
              ...action(
                t("discover"),
                caution(
                  t("discover"),
                  t("localWarning"),
                  () =>
                    void run(t("discover"), async () => {
                      const data = await post<{ tools: Tool[] }>(["agents", agent, "discover", rid], {});
                      const updated = await request<Binding>(orgId, [id, "agents", agent]);
                      if (!alive.current) return;
                      if (updated.revision !== a.revision) {
                        setFailure({ text: t("stale_revision"), load: true });
                        return;
                      }
                      setView((now) => now && { ...now, binding: updated });
                      setPrefs(updated.preferences);
                      setTools(data.tools);
                    }),
                  { danger: false, detail: machine?.name + "\n" + pretty(endpoint) },
                ),
                { disabled: prefsChanged || waiting },
              ),
              hint: prefsChanged ? t("saveFirst") : undefined,
            });
          if (tools?.length === 0) link.push(note(t("noTools")));
          for (const tool of tools ?? []) {
            const saved = chosen.tools?.[tool.name];
            const current = saved?.digest === tool.digest ? saved : undefined;
            const changeTool = (p: Permission) =>
              update({ ...chosen, tools: { ...chosen.tools, [tool.name]: { ...p, digest: tool.digest } } });
            const card = group(
              tool.name,
              ...(tool.description ? [note(tool.description)] : []),
              code(t("requirements"), pretty(tool.inputSchema ?? {}), true),
              pick(
                t("mode"),
                modes,
                current?.mode ?? "disabled",
                (mode) => changeTool({ mode, policy: current?.policy }),
                show,
                true,
              ),
            );
            const last = groups.at(-1);
            if (last) last.end = t(current?.mode ?? "disabled");
            if (current && current.mode !== "disabled")
              card.push(...controlsFor(current.policy, (policy) => changeTool({ mode: current.mode, policy }), true));
          }
        } else {
          const { accounts } = ep;
          valid = !!chosen.connectionId && accounts.some((c) => c.id === chosen.connectionId);
          link.push(
            pick(
              t("account"),
              ["", ...accounts.map((c) => c.id)],
              chosen.connectionId ?? "",
              (connectionId) => update({ ...chosen, connectionId: connectionId || undefined }),
              (k) => accounts.find((c) => c.id === k)?.label ?? t("choose"),
            ),
          );
          const reference = endpoint.authentication.reference;
          if (reference) link.push(field(t("vault"), vault, setVault, { hint: reference }));
          link.push({
            ...action(
              t("connect"),
              caution(
                t("connect"),
                t("connectHelp"),
                () =>
                  void run(t("connect"), async () => {
                    const response = await post<{ status: string; authorizeUrl?: string }>(["connect"], {
                      baseRevision,
                      resourceId: rid,
                      endpoint: ep.name,
                      url: endpoint.url,
                      client: options.client,
                      confirm: true,
                      ...(reference ? { vaultReference: vault } : {}),
                    });
                    if (!alive.current) return;
                    if (response.status === "oauth" && response.authorizeUrl?.startsWith("https://")) {
                      const completed = await options.open(response.authorizeUrl, resource.name);
                      if (completed === "closed") return;
                      if (completed === "leaving") {
                        tell(t("signup"));
                        return;
                      }
                    } else if (response.status !== "connected") {
                      tell(t("needsKey"));
                      return;
                    }
                    const updated = await request<Binding>(orgId, [id, "agents", agent]);
                    if (!alive.current) return;
                    setView((now) => now && { ...now, binding: updated });
                    tell(t("connected"));
                  }),
                { danger: false, detail: endpoint.url + "\n" + (reference ?? endpoint.authentication.type) },
              ),
              { disabled: waiting || (!!reference && reference !== vault) },
            ),
            hint: t("connectHelp"),
          });
        }
      }
    }
    footer = {
      note: valid ? undefined : t("required"),
      actions: [primary(t("save"), savePrefs, !valid || !dirty)],
    };
  } else {
    const pending = disconnected ? [] : s.pending;
    const expired = s.credential?.expiresAt && past(s.credential.expiresAt);
    if (!disconnected && !s.enabled)
      group(
        "",
        note(
          t("pauseHelp"),
          "warn",
          action(t("openSettings"), () => deeper(page("settings"))),
        ),
      );
    else if (!disconnected && s.kind === "push" && expired)
      group(
        "",
        note(
          t("credentialExpired"),
          "warn",
          action(t("rotate"), () => deeper({ id, part: "settings", credential: true })),
        ),
      );
    if (pending.length)
      group(
        t("pending"),
        ...pending.map(
          (plan): SourceControl => ({
            type: "open",
            label: t("review"),
            hint: line(t("expires"), stamp(plan.expiresAt)),
            state: past(plan.expiresAt)
              ? { label: t("expiredState"), tone: "danger", icon: "clock" }
              : plan.approved
                ? { label: t("approvedState"), tone: "done", icon: "check" }
                : plan.conflicts
                  ? { label: t("nameProblems"), tone: "danger", icon: "alert" }
                  : plan.reviewRequired
                    ? { label: t("requiredApprovals"), tone: "waiting", icon: "alert" }
                    : undefined,
            press: () => deeper({ id, review: plan.id }),
          }),
        ),
      );
    else if (!disconnected && s.enabled && !expired && s.kind === "push" && !s.lastSyncAt)
      group(
        "",
        note(
          t(s.credential ? "waitingSync" : "setup"),
          undefined,
          s.credential
            ? undefined
            : action(t("issue"), () => deeper({ id, part: "settings", credential: true }), { primary: true }),
        ),
      );
    group(
      "",
      {
        type: "facts",
        label: t("overview"),
        facts: [
          { label: t("status"), value: stateOf(s).label, state: stateOf(s) },
          { label: t("owner"), value: t(s.scope === "personal" ? "you" : "workspace") },
          { label: t("delivery"), value: t(s.kind) },
          { label: t("revision"), value: String(s.revision) },
          ...(s.kind === "push" ? [{ label: t("last"), value: s.lastSyncAt ? stamp(s.lastSyncAt) : t("never") }] : []),
        ],
      },
      copyable(t("id"), s.id),
    );
    if (!disconnected && kinds.some((k) => s.counts[k]))
      group(t("agents"), {
        type: "open",
        label: t("chooseAgents"),
        hint: t("syncNoAccess"),
        press: () => deeper(page("agents")),
      });
    if (!disconnected)
      group(
        t("resources"),
        ...kinds.map(
          (k): SourceControl => ({
            type: "open",
            label: t(k === "skill" ? "skills" : k === "mcp-server" ? "servers" : k),
            value: String(s.counts[k]),
            press: () => {
              trail.current.push({ at, query: filter, typed: term, shown: visible });
              go(page("resources"), { left: { query: { kind: k }, typed: "", shown: PAGE } });
            },
          }),
        ),
      );
  }
  return result();
}

/** Some resources legitimately share a visible title across kinds. Keep keys stable when the
 * owner searches or switches tabs and preserve input focus as text changes. */
export function keyedControls<T extends { title: string } | SourceControl>(list: T[]) {
  const counts = new Map<string, number>();
  return list.map((item) => {
    const label = "title" in item ? item.title : item.type + "-" + item.label;
    const next = (counts.get(label) ?? 0) + 1;
    counts.set(label, next);
    return { key: label + "-" + next, item };
  });
}
