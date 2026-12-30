import { type DeskRight, defaultSupervisorRights, managedRights, operatorRights } from "@agenteschat/ui/support-access";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useApi } from "../api/context";
import { useAgents, useChannels, useRoles, useTeam } from "../api/queries";
import { type Desk, deskApi } from "./support-desk";
import { formatHour } from "./support-service";
import type {
  Account,
  Catalog,
  ConnectorTool,
  Health,
  Interface,
  Mapping,
  Named,
  PolicyPreview,
  Settings,
  Setup,
  ToolSpec,
} from "./support-types";
import type { TextFor } from "./support-words";

// Keep account-wide effects out of the default profile and preserve choices in
// the other sections when changing a single permission.
export function permissionSections(m: Mapping) {
  if (!m.deskRole) return [];
  const section = (label: "deskRights" | "teamRights" | "managedPermissions", keys: readonly DeskRight[]) => {
    const selected = keys.filter((k) => m.rights?.includes(k));
    return {
      label,
      keys,
      selected,
      update: (next: readonly string[]) => [
        ...(m.rights ?? []).filter((r) => !keys.includes(r)),
        ...keys.filter((r) => next.includes(r)),
      ],
    };
  };
  const daily = section("deskRights", operatorRights);
  return m.deskRole === "supervisor"
    ? [daily, section("teamRights", defaultSupervisorRights), section("managedPermissions", managedRights)]
    : [daily];
}

const ephemeral = { gcTime: 0, retry: false } as const;
const panelAccess = (settings: Settings, m: Mapping) =>
  m.panelActions ?? (!m.deskRole && settings.writes && !settings.conversationActionsOnly);

export function useSupportDirectory(orgId: string) {
  const people = useTeam(orgId).data?.people ?? [];
  const roles = useRoles(orgId).data?.roles ?? [];
  const agents = useAgents(orgId).data?.filter((v) => v.scope !== "personal" && !v.external) ?? [];
  const channels =
    useChannels(orgId).data?.filter(
      (v) => v.layout !== "alerts" && (v.layout !== "forum" || v.visibility === "private"),
    ) ?? [];
  return { people, roles, agents, channels };
}
export function useSettings(desk: Desk, account: Account) {
  const { orgId, userId } = desk;
  const { connectionId, admin } = account;
  const request = useApi().supportDesk;
  const api = useMemo(() => deskApi(request, orgId, connectionId), [request, orgId, connectionId]);
  const id = ["support-desk", orgId, userId, connectionId, "admin", account.revision];
  const [active, select] = useState<"overview" | "access" | "interfaces" | "health">("overview");
  const [preview, setPreview] = useState<PolicyPreview>();
  const [setup, set] = useState<Setup>(() => ({
    connectionId,
    label: account.label,
    revision: account.revision,
    enabled: account.enabled,
    retentionDays: admin?.retentionDays ?? 30,
    replySlaMinutes: admin?.replySlaMinutes ?? null,
    settings: admin?.settings ?? {
      mappings: [],
      writes: false,
      panels: [],
      escalationChannels: [],
      fields: [],
      includeTickets: false,
      includeContacts: false,
      historyDays: 0,
    },
  }));
  const [current, choose] = useState(setup.settings.mappings[0]?.userId ?? "");
  const patch = (patch: Partial<Setup>) => {
    setPreview(undefined);
    set((s) => ({ ...s, ...patch }));
  };
  const change = (values: Partial<Settings>) => {
    setPreview(undefined);
    set((s) => ({ ...s, settings: { ...s.settings, ...values } }));
  };
  const settings = setup.settings;
  const canDraft =
    !!settings.assistantId && settings.mappings.some((m) => m.userId === userId && m.grants.includes("assist"));
  const drafts = (enable: boolean) =>
    change(enable && canDraft ? { autoDraftFor: userId } : { autoDraftFor: null, draftDailyLimit: undefined });
  const mapped = settings.mappings.find((m) => m.userId === current);
  const mapping: Mapping = mapped ?? {
    userId: current,
    grants: ["read"],
    panelActions: false,
    providerAdminId: null,
    queueIds: [],
    roleIds: [],
    useSharedSender: false,
  };
  const map = (v: Partial<Mapping>) => {
    if (!current) return;
    const next = { ...mapping, ...v, userId: current };
    change({
      mappings: mapped ? settings.mappings.map((m) => (m.userId === current ? next : m)) : [...settings.mappings, next],
    });
  };
  const chooseProfile = (role: "operator" | "supervisor") => {
    if (role === mapping.deskRole) return;
    const base = mapping.grants.filter((g) => g !== "bulk");
    const grants: Mapping["grants"] = [
      ...new Set<Mapping["grants"][number]>([
        ...base,
        "read",
        "triage",
        "note",
        "reply",
        "edit",
        "outbound",
        "share",
        "tickets",
        "contacts",
      ]),
    ];
    if (role === "supervisor") grants.push("bulk");
    map({
      deskRole: role,
      rights: role === "supervisor" ? [...operatorRights, ...defaultSupervisorRights] : [...operatorRights],
      grants,
      panelActions: mapping.panelActions ?? false,
    });
  };
  const forget = () => change({ mappings: settings.mappings.filter((m) => m.userId !== current) });
  const verify = async () => setPreview(await desk.root.post<PolicyPreview>("preview", setup));
  const commit = async () => {
    if (!preview) return;
    await desk.root.post("apply", { token: preview.token });
    setPreview(undefined);
    await desk.refresh();
  };
  const catalog = useQuery({
    ...ephemeral,
    queryKey: [...id, "catalog"],
    enabled: !!admin && (active === "interfaces" || active === "access" || !!preview?.policy.settings.panels.length),
    queryFn: ({ signal }) => api.get<Catalog>("interfaces", {}, signal),
  });
  const [panel, edit] = useState<Interface>();
  const connectorId = panel?.connectorId;
  const connector = useQuery({
    ...ephemeral,
    queryKey: [...id, "tools", connectorId],
    enabled: !!admin && !!connectorId && active === "interfaces",
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => api.get<{ tools: ConnectorTool[] }>("interfaces", { connectorId }, signal),
  });
  const save = async () => {
    if (!panel) return;
    await api.post("interfaces", [panel]);
    edit(undefined);
    await catalog.refetch();
    await desk.refresh();
  };
  const health = useQuery({
    ...ephemeral,
    queryKey: [...id, "health"],
    enabled: !!admin && active === "health",
    queryFn: ({ signal }) => api.get<Health>("health", {}, signal),
    refetchInterval: 60000,
  });
  const recover = async (eventId?: string) => {
    await api.post("recover", { eventId });
    await health.refetch();
  };
  const remove = async () => {
    await api.post("remove", { revision: account.revision });
    await desk.refresh();
  };
  const disconnect = async () => {
    await api.post("disconnect", {});
    await desk.refresh();
  };
  return {
    api,
    account,
    drafts,
    chooseProfile,
    panelActions: (m: Mapping) => panelAccess(settings, m),
    draftLimits: ["60", "300"] as const,
    draftLimit: String(settings.draftDailyLimit ?? 60),
    setDraftLimit: (v: string) => change({ draftDailyLimit: v === "300" ? 300 : undefined }),
    canDraft,
    orgId,
    setup,
    settings,
    patch,
    change,
    verify,
    commit,
    preview,
    clear: () => setPreview(undefined),
    mapping,
    map,
    mapped,
    forget,
    current,
    choose,
    catalog,
    connector,
    save,
    panel,
    edit,
    health,
    recover,
    remove,
    disconnect,
    active,
    select,
  };
}
export type Admin = ReturnType<typeof useSettings>;

// Describe the server's confirmation, even if the operator changed the form during the request.
export function usePolicyReview(a: Admin, preview: PolicyPreview, l: TextFor, time: (value: string) => string) {
  const { people, roles, agents, channels } = useSupportDirectory(a.orgId);
  const { settings: s, enabled, retentionDays, replySlaMinutes } = preview.policy;
  const dir = a.account.admin?.dir;
  const name = (items: readonly Named[] | undefined, id: string) => items?.find((item) => item.id === id)?.name || id;
  const yes = (value: boolean) => l(value ? "yes" : "no");
  const summary = {
    enabled: yes(enabled),
    writes: yes(s.writes),
    conversationActionsOnly: s.writes ? yes(!!s.conversationActionsOnly) : null,
    actualSender: preview.sender,
    draftStatus: yes(!!s.autoDraftFor),
    draftDailyLimit: s.autoDraftFor ? (s.draftDailyLimit ?? 60) : null,
    draftOwner: s.autoDraftFor ? name(people, s.autoDraftFor) : null,
    assistant: s.assistantId ? name(agents, s.assistantId) : null,
    since: time(preview.since),
    estimated: preview.estimated ?? l("unknown"),
    retention: retentionDays,
    ...(s.service
      ? {
          localService: yes(true),
          autoRoute: yes(s.service.automatic),
          firstTarget: s.service.first,
          nextTarget: s.service.next,
          resolutionTarget: s.service.resolution,
          maxConcurrent: s.service.capacity,
          serviceHours: s.service.hours
            ? s.service.hours.zone +
              " · " +
              s.service.hours.days.join(", ") +
              " · " +
              formatHour(s.service.hours.start) +
              " – " +
              formatHour(s.service.hours.end)
            : "24/7",
        }
      : {}),
    timer: replySlaMinutes,
    includeContacts: yes(s.includeContacts),
    fields: s.includeContacts ? s.fields.map((k) => l(k)).join(", ") : null,
    includeTickets: yes(s.includeTickets),
    panels: s.panels.map((id) => name(a.catalog.data?.installed, id)).join(", "),
    escalate: s.escalationChannels.map((id) => name(channels, id)).join(", "),
    members: s.mappings.length,
  };
  const operators = s.mappings.map((m) => ({
    id: m.userId,
    name: name(people, m.userId),
    facts: {
      actualSender: m.useSharedSender
        ? preview.sender
        : m.providerAdminId
          ? name(dir?.admins, m.providerAdminId)
          : l("none"),
      inboxes: m.queueIds
        .map((id) => (id === "unassigned" ? l("unassigned") : name(dir?.teams, id.slice(5))))
        .join(", "),
      roles: m.roleIds.map((id) => name(roles, id)).join(", "),
      deskRole: m.deskRole ? l(m.deskRole) : null,
      deskRights: m.deskRole ? m.rights?.map((r) => l(r)).join(" · ") || l("none") : null,
      access: m.grants.map((g) => l(g)).join(" · "),
      panelActions: m.grants.includes("panels") ? yes(panelAccess(s, m)) : null,
    },
  }));
  return { summary, operators };
}
export const newInterface = (connectorId = ""): Interface => ({
  connectorId,
  revision: 0,
  name: "",
  enabled: false,
  options: {
    entry: "",
    tools: [],
    fields: [],
    allowText: false,
    order: 100,
    height: 320,
    load: "manual",
    collapsed: false,
  },
});
export const newGrant = (tool: ConnectorTool): ToolSpec => ({
  name: tool.name,
  mode: tool.read ? "read" : "review",
  input: {},
  roles: [],
  reviewers: [],
});
export const panelBindings = ["conversation", "ticket", "contact", "external", "email"] as const;
export function canSave(panel: Interface, list: ConnectorTool[]) {
  const options = panel.options;
  const main = list.find((v) => v.name === options.entry);
  if (!panel.name.trim() || !main?.read || !main.app || !main.uri || !options.tools.some((t) => t.name === main.name))
    return false;
  return options.tools.every((t) => {
    const target = list.find((v) => v.name === t.name);
    return (
      !!target?.app &&
      (!target.uri || target.uri === main.uri) &&
      (t.mode === "read" ? target.read : t.reviewers.length > 0) &&
      Object.keys(t.input).length > 0 &&
      target.required.every((k) => !!Object.hasOwn(t.input, k))
    );
  });
}

export function draftSummary(d: NonNullable<Health["drafts"]>, l: TextFor) {
  return [
    l("draftStatus"),
    d.warning ? l(d.limited ? "draftLimited" : "draftWarning") : null,
    `${l("draftDay")} ${d.today}/${d.daily}`,
    `${l("draftMonth")} ${(d.spentCents / 100).toFixed(2)}/${d.monthlyCents / 100} USD`,
    d.failed ? `${l("draftErrors")} ${d.failed}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
