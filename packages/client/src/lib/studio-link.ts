/** Product name shared by the navigation entry and its lazy page in every shipped locale. */
export const appsTitle = "Apps";
export type Values = Record<string, unknown>;
export const filters = ["all", "favorites", "recent", "mine", "manage"] as const;
export type Filter = (typeof filters)[number] | "pinned";
export const panels = [
  "overview",
  "preview",
  "code",
  "changes",
  "versions",
  "logs",
  "infrastructure",
  "tools",
  "access",
] as const;
export type Panel = (typeof panels)[number];
export type Address = {
  app?: string;
  view?: Panel | "run";
  draft?: string;
  path?: string;
  filter?: Filter;
  standalone?: string;
  settings?: "workspace";
};
const uuid = (v: unknown) =>
  typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v) ? v : undefined;
const choice = <T extends string>(value: unknown, list: readonly T[]) => list.find((i) => i === value);
export function parseAppAddress(input: Values): Address {
  const { app, draft, path, filter, view, standalone } = input;
  return {
    app: uuid(app),
    ...(input.settings === "workspace" && !uuid(app) ? { settings: "workspace" as const } : {}),
    draft: uuid(draft),
    filter: choice(filter, [...filters, "pinned"] as const),
    view: choice(view, [...panels, "run"] as const),
    path: typeof path === "string" && path.length <= 256 ? path : undefined,
    standalone:
      typeof standalone === "string" && /^https:\/\/[a-z0-9.-]{3,253}$/.test(standalone) ? standalone : undefined,
  };
}
export function nativeStudioPath(s: Address) {
  const pairs = Object.entries(parseAppAddress(s)).flatMap(([k, value]) =>
    value ? [k + "=" + encodeURIComponent(value)] : [],
  );
  return "/apps" + (pairs.length ? "?" + pairs.join("&") : "");
}
export function appLink(base: string, orgId: string, s: Address) {
  const u = new URL("/org/" + encodeURIComponent(orgId) + "/apps", base);
  for (const [k, v] of Object.entries(parseAppAddress(s))) if (v) u.searchParams.set(k, v);
  return u.href;
}
export function externalOrigin(raw?: string) {
  if (!raw) return;
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" && u.origin === raw && !u.port) return u.origin;
  } catch {}
}
