import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useApi } from "../api/context";
import { type Desk, deskApi } from "./support-desk";
import type {
  Account,
  Catalog,
  ConnectorTool,
  Health,
  Interface,
  Mapping,
  PolicyPreview,
  Settings,
  Setup,
  ToolSpec,
} from "./support-types";

const ephemeral = { gcTime: 0, retry: false } as const;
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
  const drafts = (enable: boolean) => change({ autoDraftFor: enable && canDraft ? userId : null });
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
    enabled: !!admin && (active === "interfaces" || active === "access"),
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

export function draftSummary(d: NonNullable<Health["drafts"]>, l: import("./support-words").TextFor) {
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
