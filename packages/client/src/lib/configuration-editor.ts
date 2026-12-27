import { useEffect, useRef, useState } from "react";
import { useApi } from "../api/context";
import { useChannels } from "../api/queries";
import { type SourceWord, sourceError, sourceText } from "./configuration-words";
import { errorCode } from "./errors";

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
};
type View = {
  list: Library;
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
type Alert = { label: string; message: string; danger: boolean; run: () => void };
type Option = { key: string; label: string };
export type SourceControl =
  | {
      type: "action";
      label: string;
      hint?: string;
      press: () => void;
      primary?: boolean;
      danger?: boolean;
      disabled?: boolean;
    }
  | { type: "text"; label: string; hint?: string }
  | { type: "code"; label: string; value: string; secret?: boolean }
  | { type: "check"; label: string; hint?: string; value: boolean; change: (on: boolean) => void }
  | { type: "field"; label: string; value: string; change: (s: string) => void; multiline?: boolean; search?: boolean }
  | { type: "choose"; label: string; options: Option[]; value: string; change: (s: string) => void };
export type SourceGroup = { title: string; rows: SourceControl[] };
type Options = {
  orgId: string;
  language: string;
  agentId?: string;
  scope?: SourceScope;
  advanced?: boolean;
  copy: (value: string) => Promise<unknown>;
  client: "mobile" | "desktop" | "web";
  open: (url: string, name: string) => Promise<"returned" | "leaving" | "closed">;
  error: (error: unknown) => string;
};
type Request = ReturnType<typeof useApi>["configuration"];
async function fetchView(
  request: Request,
  org: string,
  loc: Location,
  signal: AbortSignal,
  filter: Query,
): Promise<View> {
  const read = <T>(path: string[], query?: Query) => request<T>(org, path, { signal, query });
  const list = await read<Library>([]);
  const id = loc.id;
  if (!id) return { list };
  const source = await read<Status>([id]);
  const view: View = { list, source };
  if (loc.review) {
    view.review = await read<Review>([id, "plans", loc.review]);
    if (loc.ref) view.compare = await read<Preview>([id, "plans", loc.review], { resource: loc.ref });
  } else if (loc.disconnect || loc.part === "agents") {
    view.agents = (await read<{ items: Agent[] }>([id, "agents"])).items;
    if (loc.disconnect) view.impact = await read([id, "disconnect"]);
    else if (loc.agent && view.agents.some((a) => a.id === loc.agent))
      view.binding = await read([id, "agents", loc.agent]);
  } else if (loc.part === "resources") {
    if (loc.resource) view.detail = await read([id, "resources", loc.resource]);
    else view.catalog = await read([id, "resources"], filter);
  } else if (loc.part === "history") view.history = await read([id, "history"], filter);
  return view;
}
const pretty = (data: unknown) => JSON.stringify(data, null, 2);
const added = <T>(items: T[], k: T, value: boolean) =>
  value ? [...new Set([...items, k])] : items.filter((x) => x !== k);
const defaultLimit: Limit = { sharing: "private", trustedChannels: [] };
const kindOf = (e: Endpoint) => (e.endpoint.transport === "stdio" ? e.endpoint.command : e.endpoint.url);
const modes: Access[] = ["disabled", "ask", "allow"];

// The owner screens share all state transitions. There are no background reads of a skill's files,
// speculative starts of local commands or persisted query-cache entries for credential responses.
export function useConfigurationEditor(options: Options) {
  const { orgId, language } = options;
  const t = sourceText(language);
  const { configuration: request } = useApi();
  const channels = useChannels(orgId).data?.filter((c) => c.isMember) ?? [];
  const [scope, setScope] = useState<SourceScope>(options.scope ?? "personal");
  const [loc, setLoc] = useState<Location>({});

  const [view, setView] = useState<View>();
  const [waiting, setWaiting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [notice, tell] = useState("");
  const [alert, setAlert] = useState<Alert>();
  const [secret, setSecret] = useState("");
  const [filter, setFilter] = useState<Query>({});
  const [term, search] = useState("");
  const [draft, setDraft] = useState("");
  const [chosen, setChosen] = useState<Scope[]>(["read", "plan", "sync", "skills:sync", "instructions:sync"]);
  const [days, setDays] = useState("30");
  const [sharing, setSharing] = useState<Limit>(defaultLimit);
  const [prefs, setPrefs] = useState<Preferences>({ inherit: [], overrides: {} });
  const [tools, setTools] = useState<Tool[]>();
  const [editor, edit] = useState("");
  const [visible, setVisible] = useState(30);
  const [vault, setVault] = useState("");
  const running = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const order = ++generation.current;
    setWaiting(true);
    setProblem(undefined);
    fetchView(request, orgId, loc, controller.signal, filter).then(
      (next) => {
        if (controller.signal.aborted || order !== generation.current) return;
        setView(next);
        setWaiting(false);
        setPrefs(next.binding?.preferences ?? { inherit: [], overrides: {} });
        setSharing(next.source?.policy ?? defaultLimit);
        if (next.source?.credential) setChosen(next.source.credential.scopes);
        setDraft(loc.part === "settings" ? (next.source?.name ?? "") : "");
        edit(
          next.detail?.spec
            ? next.detail.kind === "mcp-server"
              ? pretty(next.detail.spec)
              : (next.detail.files?.find(
                  (f) => f.path === (next.detail?.kind === "skill" ? "SKILL.md" : "INSTRUCTIONS.md"),
                )?.content ?? "")
            : "",
        );
      },
      (e: unknown) => {
        if (!controller.signal.aborted && order === generation.current) {
          setWaiting(false);
          setView(undefined);
          setProblem(e);
        }
      },
    );
    return () => controller.abort();
  }, [filter, orgId, request, loc]);
  useEffect(() => {
    if (!secret) return;
    const timer = setTimeout(() => setSecret(""), 120000);
    return () => clearTimeout(timer);
  }, [secret]);
  const go = (next: Location, query: Query = {}) => {
    ++generation.current;
    setWaiting(true);
    setView(undefined);
    setProblem(undefined);
    setSecret("");
    setAlert(undefined);
    tell("");
    setTools(undefined);
    setVault("");
    setFilter(query);
    search("");
    setVisible(30);
    setLoc(next);
  };
  const refresh = () => {
    setAlert(undefined);
    setTools(undefined);
    setVault("");
    setLoc((current) => ({ ...current }));
  };
  const run = async (op: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setAlert(undefined);
    tell("");
    setProblem(undefined);
    try {
      await op();
    } catch (error) {
      setProblem(error);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const id = loc.id ?? "";
  const source = view?.source;
  const s = source;
  const disconnected = !!s?.disconnectedAt;
  const baseRevision = s?.revision ?? 0;
  const post = <T>(path: string[], json: unknown, method: "POST" | "PATCH" | "DELETE" | "PUT" = "POST") =>
    request<T>(orgId, [id, ...path], { method, json });
  const save = (
    path: string[],
    json: unknown,
    method: "POST" | "PATCH" | "DELETE" | "PUT" = "POST",
    backTo?: Location,
  ) =>
    void run(async () => {
      await post(path, json, method);
      if (backTo) go(backTo);
      else refresh();
      tell(t("saved"));
    });
  const stamp = (iso: string) => new Date(iso).toLocaleString(language);
  const show = (v: SourceWord) => t(v);
  const groups: SourceGroup[] = [];
  const group = (title: string, ...data: SourceControl[]) => {
    const rows = data;
    groups.push({ title, rows });
    return rows;
  };
  const action = (
    label: string,
    press: () => void,
    hint?: string,
    props: Partial<Extract<SourceControl, { type: "action" }>> = {},
  ): SourceControl => ({ type: "action", label, hint, press, ...props });
  const button = (label: string, press: () => void, disabled = false) =>
    action(label, press, undefined, { primary: true, disabled });
  const caution =
    (label: string, message: string, run: () => void, danger = true) =>
    () =>
      setAlert({ label, message, run, danger });
  const text = (label: string, hint?: string): SourceControl => ({ type: "text", label, hint });
  const code = (label: string, value: string): SourceControl => ({ type: "code", label, value });
  const field = (label: string, value: string, change: (s: string) => void, multiline = false): SourceControl => ({
    type: "field",
    label,
    value,
    change,
    multiline,
  });
  const find = (): SourceControl => ({ type: "field", label: t("search"), value: term, change: search, search: true });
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
  ): SourceControl {
    return {
      type: "choose",
      label,
      options: values.map((v) => ({ key: v, label: word(v) })),
      value,
      change: (v) => {
        const next = values.find((x) => x === v);
        if (next !== undefined) change(next);
      },
    };
  }
  const includes = (...args: string[]) => args.join(" ").toLowerCase().includes(term.trim().toLowerCase());
  const copy = (value: string) =>
    void run(async () => {
      await options.copy(value);
      tell(t("copied"));
    });
  const controlsFor = (
    policy: Limit | undefined,
    change: (limit: Limit | undefined) => void,
    inherit: boolean,
  ): SourceControl[] => {
    const choices: ("inherit" | Sharing)[] = inherit
      ? ["inherit", "private", "ask", "trusted", "anywhere"]
      : ["private", "ask", "trusted", "anywhere"];
    const selected = policy?.sharing ?? (inherit ? "inherit" : "private");
    const rows = [
      pick(
        t("sourcePolicy"),
        choices,
        selected,
        (v) => change(v === "inherit" ? undefined : { sharing: v, trustedChannels: policy?.trustedChannels ?? [] }),
        show,
      ),
    ];
    if (policy?.sharing === "trusted") {
      if (!channels.length) rows.push(text(t("none")));
      for (const c of channels)
        rows.push(
          check(c.name, policy.trustedChannels.includes(c.id), (on) =>
            change({ ...policy, trustedChannels: added(policy.trustedChannels, c.id, on) }),
          ),
        );
    }
    return rows;
  };
  const showDetail = (head: string, d: Detail | null | undefined) => {
    if (!d || !d.spec) {
      group(head, text(t("none")));
      return;
    }
    const rows = group(head, code(t("version"), pretty(d.spec)));
    for (const file of d.files ?? []) rows.push(code(file.path, file.content ?? String(file.bytes) + " B"));
  };
  const page = (part: Part): Location => ({
    id,
    part,
    ...(part === "agents" && options.agentId ? { agent: options.agentId } : {}),
  });
  const overview: Location = { id };
  const home = (next: Source) =>
    go({ id: next.id, ...(options.agentId && !next.disconnectedAt ? { part: "agents", agent: options.agentId } : {}) });
  const back = () =>
    go(
      loc.ref
        ? { id, review: loc.review }
        : loc.resource
          ? { ...loc, resource: undefined }
          : loc.agent
            ? { id, part: "agents" }
            : loc.credential || loc.disconnect
              ? { id, part: "settings" }
              : loc.review || (loc.part && loc.part !== "overview")
                ? overview
                : {},
    );
  const header = s?.name ?? t("library");
  const result = () => ({
    header,
    groups,
    waiting,
    busy,
    alert,
    cancel: () => setAlert(undefined),
    back: id ? back : undefined,
    refresh,
    problem: problem ? (sourceError(language, errorCode(problem)) ?? options.error(problem)) : "",
    notice,
    secret: !!secret,
    tabs:
      s && !secret && !loc.resource && !loc.credential && !loc.review && !loc.disconnect
        ? (["overview", "resources", "agents", "history", "settings"] as const)
            .filter((k) => !disconnected || k === "overview" || k === "history")
            .map((k) => ({ key: k, label: t(k), current: k === (loc.part ?? "overview"), select: () => go(page(k)) }))
        : [],
  });
  if (!view || waiting) return result();
  if (secret) {
    group(
      t("onlyOnce"),
      { type: "code", label: t("credentials"), value: secret, secret: true },
      button(t("copyText"), () => copy(secret)),
      action(t("done"), () => go({ id, part: "settings" })),
    );
    return result();
  }
  if (!s) {
    const { list } = view;
    const rows = group(t("library"), text(t("description")));
    if (!list.available) rows.push(text(t("disabledServer")));
    if (list.canManageWorkspace) rows.push(pick(t("scope"), ["personal", "workspace"] as const, scope, setScope, show));
    const items = list.sources.filter((i) => i.scope === (list.canManageWorkspace ? scope : "personal"));
    if (items.length > 5) rows.push(find());
    for (const v of items.filter((i) => includes(i.name, i.id)))
      rows.push(
        action(
          v.name,
          () => home(v),
          [
            t(v.kind),
            t("revision") + " " + v.revision,
            v.disconnectedAt ? t("disconnected") : v.enabled ? t("active") : t("paused"),
          ].join(" · "),
        ),
      );
    if (!items.length) rows.push(text(t("empty")));
    if (list.available)
      group(
        t("newSource"),
        field(t("name"), draft, setDraft),
        button(
          t("create"),
          () =>
            void run(async () => {
              const created = await request<Source>(orgId, [], {
                method: "POST",
                json: { scope: list.canManageWorkspace ? scope : "personal", name: draft.trim() },
              });
              go({ id: created.id });
            }),
          !draft.trim(),
        ),
      );
    return result();
  }

  if (view.review) {
    const p = view.review;
    if (view.compare) {
      showDetail(t("before"), view.compare.before);
      showDetail(t("after"), view.compare.after);
      return result();
    }
    const refRows = group(
      t("review"),
      text(p.revision, t("expires") + " · " + stamp(p.expiresAt)),
      code(t("id"), p.manifestDigest),
    );
    for (const name of actions) {
      if (!p[name].length) continue;
      const rows = group(t(name) + " · " + p[name].length);
      for (const item of p[name])
        rows.push(action(item.id, () => go({ ...loc, ref: item.kind + ":" + item.id }), t(item.kind)));
    }
    if (p.missingBlobs.length) refRows.push(text(t("missing")));
    if (p.conflicts.length) refRows.push(text(t("conflicts")));
    if (p.approved) refRows.push(text(t("approved")));
    const review = group(t("pending"));
    if (!p.approved && p.requiredApprovals.length)
      review.push(
        button(
          t("approve"),
          caution(
            t("approve"),
            p.revision + " · " + p.manifestDigest,
            () => save(["review"], { planId: p.planId, manifestDigest: p.manifestDigest }, "POST", overview),
            false,
          ),
          !!(p.missingBlobs.length || p.conflicts.length),
        ),
      );
    review.push(
      action(
        t("decline"),
        caution(t("decline"), p.revision, () => save(["plans", p.planId], undefined, "DELETE", overview)),
        undefined,
        { danger: true },
      ),
    );
  } else if (view.impact) {
    const impact = view.impact;
    const rows = group(
      t("disconnect"),
      text(t("impact")),
      text(t("resources"), String(impact.resources)),
      text(t("agents"), String(impact.agents.length)),
    );
    for (const agent of view.agents ?? [])
      if (impact.agents.includes(agent.id)) rows.push(text(agent.name, "@" + agent.handle));
    rows.push(
      action(
        t("disconnect"),
        caution(t("disconnect"), s.name, () =>
          save([], { baseRevision: impact.revision, confirm: true }, "DELETE", {}),
        ),
        undefined,
        { danger: true },
      ),
    );
  } else if (loc.credential) {
    const rows = group(t("credentials"), field(t("days"), days, setDays));
    for (const key of permissions)
      rows.push(check(t(key), chosen.includes(key), (on) => setChosen(added(chosen, key, on))));
    const issue = () =>
      void run(async () => {
        const data = await post<{ token: string }>(["credentials"], { scopes: chosen, days: Number(days) });
        setSecret(data.token);
      });
    rows.push(
      button(
        t(s.credential ? "rotate" : "issue"),
        s.credential ? caution(t("rotate"), t("rotateHelp"), issue) : issue,
        !chosen.length || !/^([1-9]|[1-8][0-9]|90)$/.test(days),
      ),
    );
  } else if (loc.part === "settings") {
    const settings = group(t("settings"), field(t("name"), draft, setDraft));
    if (s.scope === "personal")
      settings.push(...controlsFor(sharing, (v) => setSharing(v ?? defaultLimit), false), text(t("sharingHelp")));
    const modified = s.name !== draft.trim() || pretty(s.policy) !== pretty(sharing);
    settings.push(
      button(
        t("save"),
        () =>
          save(
            [],
            { name: draft.trim(), ...(pretty(s.policy) !== pretty(sharing) ? { policy: sharing } : {}) },
            "PATCH",
          ),
        !draft.trim() || !modified,
      ),
    );
    settings.push(action(t(s.enabled ? "pause" : "resume"), () => save([], { enabled: !s.enabled }, "PATCH")));
    if (s.kind === "push") {
      const creds = group(t("credentials"));
      if (s.credential) {
        if (s.credential.expiresAt) creds.push(text(t("expires"), stamp(s.credential.expiresAt)));
        creds.push(text(t("scope"), s.credential.scopes.map(show).join(" · ")));
      }
      creds.push(action(t(s.credential ? "rotate" : "issue"), () => go({ ...loc, credential: true })));
      if (s.credential)
        creds.push(
          action(
            t("revoke"),
            caution(t("revoke"), t("rotateHelp"), () => save(["credentials"], undefined, "DELETE")),
            undefined,
            { danger: true },
          ),
        );
    }
    group(
      t("disconnect"),
      action(t("disconnect"), () => go({ id, disconnect: true }), t("impact"), { danger: true }),
    );
  } else if (view.detail) {
    const d = view.detail;
    group(d.name, text(t(d.kind), t("version") + " " + d.version), code(t("requirements"), pretty(d.requirements)));
    if (d.state === "active") {
      showDetail(t("files"), d);
      if (s.kind === "copy" && options.advanced)
        group(
          t("content"),
          field(t("content"), editor, edit, true),
          button(
            t("save"),
            caution(
              t("save"),
              d.name,
              () => save(["copy"], { content: editor, confirm: true, baseRevision }, "PUT"),
              false,
            ),
            !editor.trim(),
          ),
        );
      group(
        t("detach"),
        text(t("detachHelp")),
        field(t("name"), draft, setDraft),
        button(
          t("detach"),
          () =>
            void run(async () => {
              const created = await post<{ id: string }>(["copy"], {
                resourceId: d.resourceId,
                baseRevision,
                name: draft.trim(),
              });
              go({ id: created.id });
            }),
          !draft.trim(),
        ),
      );
    }
  } else if (view.catalog) {
    const rows = group(
      t("resources"),
      find(),
      pick(
        t("kind"),
        ["all", ...kinds] as const,
        (filter.kind as Kind | undefined) ?? "all",
        (v) => setFilter({ ...filter, kind: v === "all" ? undefined : v, cursor: undefined }),
        show,
      ),
      pick(
        t("state"),
        ["all", "active", "retired"] as const,
        (filter.state as "active" | "retired" | "all" | undefined) ?? "active",
        (v) => setFilter({ ...filter, state: v, cursor: undefined }),
        show,
      ),
      action(t("search"), () => setFilter({ ...filter, q: term.trim() || undefined, cursor: undefined })),
    );
    for (const r of view.catalog.items)
      rows.push(
        action(
          r.name,
          () => go({ ...loc, resource: r.resourceId }),
          [t(r.kind), t(r.state), t("version") + " " + r.version, r.description].filter(Boolean).join(" · "),
        ),
      );
    if (!view.catalog.items.length) rows.push(text(t("none")));
    const cursor = view.catalog.nextCursor;
    if (cursor) rows.push(action(t("more"), () => setFilter({ ...filter, cursor })));
    if (filter.cursor) rows.push(action(t("return"), () => setFilter({ ...filter, cursor: undefined })));
  } else if (view.history) {
    const rows = group(t("history"));
    for (const v of view.history.items) {
      const title = t("revision") + " " + v.revision + " · " + v.label;
      rows.push(
        text(
          title,
          stamp(v.createdAt) +
            " · " +
            (["creates", "updates", "retirements"] as const).map((k) => t(k) + " " + v.summary[k]).join(" · "),
        ),
      );
      if (v.revision !== baseRevision && !disconnected)
        rows.push(
          action(
            t("rollback"),
            caution(t("rollback"), title + "\n" + t("rollbackHelp"), () =>
              save(["rollback"], { baseRevision, revision: v.revision, confirm: true }, "POST", overview),
            ),
          ),
        );
    }
    if (!view.history.items.length) rows.push(text(t("none")));
    const cursor = view.history.nextCursor;
    if (cursor) rows.push(action(t("more"), () => setFilter({ cursor })));
    if (filter.cursor) rows.push(action(t("return"), () => setFilter({})));
  } else if (loc.part === "agents") {
    const a = view.binding;
    const agent = loc.agent;
    if (!a || !agent) {
      const rows = group(t("agents"), find());
      for (const u of view.agents ?? [])
        if (includes(u.name, u.handle))
          rows.push(action(u.name, () => go({ id, part: "agents", agent: u.id }), "@" + u.handle));
      if (rows.length === 1) rows.push(text(t("none")));
      return result();
    }
    const agentName = view.agents?.find((u) => u.id === agent)?.name ?? "";
    const resource = a.resources.find((r) => r.resourceId === loc.resource);
    const savePrefs = () => save(["agents", agent], { baseRevision: a.revision, preferences: prefs }, "PUT");
    const changed = pretty(a.preferences) !== pretty(prefs);
    if (!resource) {
      const rows = group(agentName);
      if (a.external) rows.push(text(t("external")));
      else {
        rows.push(text(t("inherit"), t("inheritHelp")));
        for (const k of ["skill", "instructions"] as const)
          rows.push(
            check(t(k), prefs.inherit.includes(k), (on) =>
              setPrefs({ ...prefs, inherit: added(prefs.inherit, k, on) }),
            ),
          );
        rows.push(button(t("save"), savePrefs, !changed));
      }
      const filtered = a.resources.filter((r) => includes(r.id, r.name, t(r.kind)));
      const tools = group(t("tools"), find());
      for (const r of filtered.slice(0, visible))
        tools.push(
          action(
            r.name,
            () => go({ ...loc, resource: r.resourceId }),
            [
              t(r.kind),
              t("version") + " " + r.version,
              t(prefs.overrides[r.resourceId]?.mode ?? "inherit"),
              t(r.availability),
            ].join(" · "),
            { disabled: changed },
          ),
        );
      if (!filtered.length) tools.push(text(t("none")));
      if (filtered.length > visible) tools.push(action(t("more"), () => setVisible((x) => x + 30)));
      return result();
    }
    const rid = resource.resourceId;
    const explicit = prefs.overrides[rid];
    const chosen: Choice = explicit ?? { mode: resource.mode };
    const update = (change?: Choice) => {
      const overrides = { ...prefs.overrides };
      if (change) overrides[rid] = change;
      else delete overrides[rid];
      setPrefs({ ...prefs, overrides });
    };
    const rows = group(
      resource.name,
      text(agentName, [s.name, t("version") + " " + resource.version, t(resource.availability)].join(" · ")),
    );
    if (resource.description) rows.push(text(resource.description));
    if (resource.kind !== "mcp-server") rows.push(code(t("requirements"), pretty(resource.requirements)));
    if (a.external && resource.kind === "mcp-server") {
      rows.push(text(t("external")));
      return result();
    }
    const modeOptions: ("inherit" | Access)[] =
      resource.kind === "mcp-server" ? modes : a.external ? ["disabled", "allow"] : ["inherit", ...modes];
    rows.push(
      pick(
        t("mode"),
        modeOptions,
        explicit?.mode ?? (modeOptions.includes("inherit") ? "inherit" : "disabled"),
        (v) => update(v === "inherit" ? undefined : { ...chosen, mode: v }),
        show,
      ),
    );
    const active = explicit && explicit.mode !== "disabled";
    let valid = true;
    if (active && s.scope === "personal")
      rows.push(
        ...controlsFor(explicit.policy, (policy) => update({ ...explicit, policy }), true),
        text(t("sharingHelp")),
      );
    if (a.external && active) {
      rows.push(
        check(t("provider"), !!explicit.external, (on) => update({ ...explicit, external: on })),
        text(t("external")),
      );
      valid = !!explicit.external;
    }
    if (resource.kind === "mcp-server" && active) {
      const endpoints = resource.endpoints;
      const ep = endpoints.find((e) => e.name === chosen.endpoint);
      rows.push(
        pick(
          t("server"),
          ["", ...endpoints.map((e) => e.name)],
          chosen.endpoint ?? "",
          (endpoint) => {
            setVault("");
            setTools(undefined);
            update({ mode: chosen.mode, policy: chosen.policy, endpoint: endpoint || undefined });
          },
          (k) => (k ? k + " · " + kindOf(endpoints.find((e) => e.name === k) as Endpoint) : t("choose")),
        ),
      );
      valid = !!ep;
      if (ep) {
        const endpoint = ep.endpoint;
        rows.push(code(t("server"), pretty(endpoint)));
        if (endpoint.transport === "stdio") {
          const machine = a.machine;
          const eligible = s.scope === "personal" && machine?.online;
          valid = !!eligible && chosen.machineId === machine?.id;
          if (machine && eligible)
            rows.push(
              check(
                t("computer"),
                chosen.machineId === machine.id,
                (on) => update({ ...chosen, machineId: on ? machine.id : undefined, tools: undefined }),
                machine.name,
              ),
            );
          else rows.push(text(t(machine ? "offline" : "restricted")));
          rows.push(text(t("localWarning")));
          if (valid && !changed)
            rows.push(
              button(
                t("discover"),
                caution(
                  t("discover"),
                  machine?.name + " · " + pretty(endpoint),
                  () =>
                    void run(async () => {
                      const data = await post<{ tools: Tool[] }>(["agents", agent, "discover", rid], {});
                      const updated = await request<Binding>(orgId, [id, "agents", agent]);
                      if (updated.revision !== a.revision) throw new Error("stale_revision");
                      setView({ ...view, binding: updated });
                      setPrefs(updated.preferences);
                      setTools(data.tools);
                    }),
                  false,
                ),
              ),
            );
          if (tools?.length === 0) rows.push(text(t("none")));
          for (const tool of tools ?? []) {
            const saved = chosen.tools?.[tool.name];
            const current = saved?.digest === tool.digest ? saved : undefined;
            const changeTool = (p: Permission) =>
              update({ ...chosen, tools: { ...chosen.tools, [tool.name]: { ...p, digest: tool.digest } } });
            const card = group(
              tool.name,
              text(tool.description || tool.name),
              code(t("requirements"), pretty(tool.inputSchema ?? {})),
              pick(
                t("mode"),
                modes,
                current?.mode ?? "disabled",
                (mode) => changeTool({ mode, policy: current?.policy }),
                show,
              ),
            );
            if (current && current.mode !== "disabled")
              card.push(...controlsFor(current.policy, (policy) => changeTool({ mode: current.mode, policy }), true));
          }
        } else {
          const { accounts } = ep;
          valid = !!chosen.connectionId && accounts.some((c) => c.id === chosen.connectionId);
          rows.push(
            pick(
              t("account"),
              ["", ...accounts.map((c) => c.id)],
              chosen.connectionId ?? "",
              (connectionId) => update({ ...chosen, connectionId: connectionId || undefined }),
              (k) => accounts.find((c) => c.id === k)?.label ?? t("choose"),
            ),
          );
          const reference = endpoint.authentication.reference;
          if (reference) rows.push(field(t("vault"), vault, setVault), text(reference));
          rows.push(
            text(t("connectHelp")),
            action(
              t("connect"),
              caution(
                t("connect"),
                endpoint.url + " · " + (reference ?? endpoint.authentication.type),
                () =>
                  void run(async () => {
                    const response = await post<{ status: string; authorizeUrl?: string }>(["connect"], {
                      baseRevision,
                      resourceId: rid,
                      endpoint: ep.name,
                      url: endpoint.url,
                      client: options.client,
                      confirm: true,
                      ...(reference ? { vaultReference: vault } : {}),
                    });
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
                    {
                      const updated = await request<Binding>(orgId, [id, "agents", agent]);
                      setView({ ...view, binding: updated });
                      tell(t("connected"));
                    }
                  }),
                false,
              ),
              undefined,
              { disabled: !!reference && reference !== vault },
            ),
          );
        }
      }
    }
    const footer = group(t("tools"));
    if (!valid) footer.push(text(t("required")));
    footer.push(button(t("save"), savePrefs, !valid || !changed));
  } else {
    const info = group(
      t("overview"),
      text(t("owner"), t(s.scope === "personal" ? "you" : "workspace")),
      text(t(s.kind), t(s.disconnectedAt ? "disconnected" : s.enabled ? "active" : "paused")),
      code(t("id"), s.id),
      action(t("copyText"), () => copy(s.id)),
      text(t("revision"), String(s.revision)),
      text(t("last"), s.lastSyncAt ? stamp(s.lastSyncAt) : t("never")),
    );
    if (!disconnected) {
      if (s.kind === "push") info.push(text(t("setup")));
      const counts = group(t("resources"));
      for (const k of kinds) counts.push(action(t(k), () => go(page("resources"), { kind: k }), String(s.counts[k])));
      const pending = group(t("pending"));
      for (const plan of s.pending)
        pending.push(
          action(
            t(plan.approved ? "approved" : plan.conflicts ? "conflicts" : "review"),
            () => go({ id, review: plan.id }),
            t("expires") + " · " + stamp(plan.expiresAt),
          ),
        );
      if (!s.pending.length) pending.push(text(t("none")));
    }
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
