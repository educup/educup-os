import type { SupportProfile } from "@agenteschat/ui/support-access";
import type { ActivityChange } from "@agenteschat/ui/support-activity";
export type Entity = { id: string; name: string };
export type Named = { id: string; name?: string | null };
export const grants = [
  "read",
  "chat",
  "contacts",
  "assist",
  "triage",
  "note",
  "reply",
  "tickets",
  "edit",
  "outbound",
  "bulk",
  "panels",
  "share",
] as const;
export type Grant = (typeof grants)[number];
export const dataFields = [
  "email",
  "phone",
  "externalId",
  "attributes",
  "notes",
  "segments",
  "location",
  "companies",
] as const;
export type DataField = (typeof dataFields)[number];
export type Region = "eu" | "us" | "au";
export type Mapping = SupportProfile & {
  userId: string;
  providerAdminId: string | null;
  queueIds: string[];
  roleIds: string[];
  grants: Grant[];
  panelActions?: boolean;
  useSharedSender: boolean;
};
export type Schedule = { zone: string; days: number[]; start: number; end: number };
export type Service = {
  automatic: boolean;
  first: number;
  next: number;
  resolution: number;
  capacity: number;
  hours?: Schedule;
  since?: number;
};
export type Availability = {
  mode: "auto" | "away" | "available";
  shift?: Schedule;
  absent?: { from: number; until: number };
};
export type AgentStatus = "absent" | "away" | "offline" | "offHours" | "available";
export type Operator = Entity & { state: AgentStatus; queues: string[]; load?: number; full: boolean };
export type Roster = { profile: Availability; people: Operator[] };
export type TeamMetrics =
  | { available: false }
  | { available: true; asOf: string; rows: { admin: string; open: number; idle: number; snoozed: number }[] };
export type ServiceReport = {
  insights?: {
    scores: number[];
    activity: { start: string; end: string; count: number }[];
    chat: number;
    email: number;
  };
  asOf: string | null;
  since: string;
  until?: string;
  rows: { id: string; replies: number; closed: number; outbound: number; notes: number }[];
  totals?: {
    cases: number;
    stars: number;
    positive: number;
    rating: number | null;
    replies: number;
    timely: number;
    first: number | null;
    resolved: number;
    onTarget: number;
    resolution: number | null;
    overdue: number;
  };
};
export type Settings = {
  service?: Service;
  mappings: Mapping[];
  writes: boolean;
  conversationActionsOnly?: boolean;
  assistantId?: string | null;
  autoDraftFor?: string | null;
  draftDailyLimit?: 60 | 300;
  escalationChannels: string[];
  fields: DataField[];
  panels: string[];
  includeTickets: boolean;
  includeContacts: boolean;
  historyDays: number;
};
export type Setup = {
  connectionId: string;
  label: string;
  revision: number;
  enabled: boolean;
  replySlaMinutes: number | null;
  retentionDays: number;
  settings: Settings;
};
export type PolicyPreview = {
  policy: Setup;
  since: string;
  token: string;
  estimated: number | null;
  workspace: string;
  sender: string;
};
export type Account = {
  connectionId: string;
  label: string;
  appId: string;
  region: Region;
  enabled: boolean;
  complete: boolean;
  revision: number;
  lastSuccess: string | null;
  nextAttempt: string | null;
  errorCode: string | null;
  policy?: Mapping;
  service?: Service;
  personal: boolean;
  canWrite: boolean;
  includeTickets?: boolean;
  includeContacts?: boolean;
  conversationActionsOnly?: boolean;
  dataFields?: DataField[];
  historyDays?: number;
  sender: string | null;
  shared: boolean;
  sharedAdminId?: string;
  assistant: boolean;
  panels: string[];
  teams: Named[];
  admins: Named[];
  admin?: Pick<Setup, "settings" | "retentionDays" | "replySlaMinutes"> & {
    dir: { admins: (Named & { has_inbox_seat?: boolean })[]; me: Named; teams: Named[] };
    webhook: string;
  };
};
export type Accounts = { manage: boolean; oauth: boolean; privateInstall: boolean; items: Account[] };
export type Health = {
  drafts?: {
    spentCents: number;
    monthlyCents: number;
    today: number;
    daily: number;
    ready: number;
    failed: number;
    warning: boolean;
    limited: boolean;
  };
  pending: number;
  watermark: string | null;
  retry: string | null;
  lastSuccess: string | null;
  code: string | null;
  failed: { id: string; topic: string; attempts: number; code: string | null; receivedAt: string }[];
};
export const views = [
  "mine",
  "mentions",
  "created",
  "all",
  "unassigned",
  "favorites",
  "tickets",
  "ai",
  "human",
  "escalated",
  "waiting",
  "unanswered",
  "priority",
] as const;
export const states = ["open", "closed", "snoozed", "all"] as const;
export const sorts = ["activity", "start", "waiting", "sla", "reply", "priority", "snooze"] as const;
export type Filters = {
  view: (typeof views)[number];
  state: (typeof states)[number];
  sort: (typeof sorts)[number];
  ascending: boolean;
  ticketState?: string;
  owner?: string;
  team?: string;
  admin?: string;
  tag?: string;
  tags?: string[];
  matchTags?: "any" | "all";
  in?: "messages" | "notes" | "contacts" | "metadata";
  dateField?: "activity" | "start" | "lastReply" | "lastCustomer";
  orderByField?: string;
  conditions?: { field: string; equals?: string }[];
  field?: string;
  equals?: string;
  columns?: string[];
  channel?: string;
  priority?: string;
  query?: string;
  after?: string;
  before?: string;
  attachments?: boolean;
  sla?: string;
  customerRating?: string;
  waitingFor?: string;
  unread?: boolean;
};
export const defaultFilters: Filters = { view: "all", state: "open", sort: "activity", ascending: false };
export type Sidebar = {
  order: string[];
  hidden: string[];
  folders: { name: string; views: string[] }[];
};
export type Layout = {
  nav: boolean;
  details: boolean;
  columns: number[];
  sections: string[];
  sectionsEdited?: boolean;
  hidden: string[];
  sidebar?: Sidebar;
  /** Missing means the built-in accelerator, empty disables the shortcut. */
  shortcuts?: Record<string, string>;
  signature?: string;
  table?: boolean;
  events?: boolean;
  collapseBots?: boolean;
};
export const defaultLayout: Layout = {
  nav: true,
  details: true,
  columns: [188, 308, 292],
  sections: ["panels", "links", "related", "details", "contact", "history"],
  hidden: [],
};
export type Preference = { key: string; owner: string; shared: boolean } & (
  | { kind: "view"; data: { name: string; filters: Filters; favorite: boolean; audience?: string } }
  | { kind: "template"; data: { name: string; body: string; audience: string } }
  | { kind: "preferences"; data: Layout }
);
export type Fields = Record<string, string | number | boolean>;
export type Target = { externalId: string; version: number };
export type Ticket = {
  number: string;
  category: string;
  type: string;
  state: string;
  stateId?: string | null;
  typeId?: string | null;
  shared?: boolean;
};
export type Summary = Target & {
  title: string;
  state: string;
  kind: "ticket" | "conversation";
  admin: string | null;
  team: string;
  updated: number;
  created: number;
  waiting: number | null;
  snooze: number | null;
  priority: string | null;
  channel: string;
  originChannel?: string;
  rating?: number | null;
  sla: string | null;
  slaName: string;
  ownerId?: string | null;
  ownerSince?: string | null;
  resolutionDueAt?: string | null;
  phase?: string | null;
  slaDueAt: string | null;
  ticket: Ticket | null;
  ai: boolean | null;
  aiOutcome: string | null;
};
export type Facets = { tags: Entity[]; channels: string[]; attributes: string[] };
export type Row = Summary & {
  lastReply?: number | null;
  lastCustomer?: number | null;
  tags?: Entity[];
  fields?: Fields;
  unread: boolean;
  favorite: boolean;
  preview: string;
  customer: string | null;
  attachments: boolean;
  replySeconds: number | null;
  closeSeconds: number | null;
};
export type Cursor = { key: number | string | boolean | null; id: string };
export type Page = {
  counts?: Partial<Record<Filters["view"] | "sharedInbox", number>>;
  items: Row[];
  next: Cursor | null;
  asOf: string | null;
  stale: boolean;
};
export type Workload = {
  asOf: string | null;
  rows: {
    team: string;
    admin: string | null;
    count: number;
    active: number;
    waiting: number;
    unowned?: number;
    overdue: number;
    medianReply: number | null;
    medianClose: number | null;
  }[];
};
export type Part = {
  page?: number;
  change?: ActivityChange;
  tags?: Entity[];
  id: string;
  type: string;
  at: number | null;
  changed: number | null;
  redacted: boolean;
  delivery?: string;
  authorId: string | null;
  author: string;
  role: string;
  ai: boolean;
  body: string;
  attachments: { url: string; name: string; mime: string; bytes: number | null }[];
  translations: Fields;
};
export type Person = Entity & { email?: string; tags?: Entity[] };
export type Candidate = Person & Target;
export type Headers = { type: string; email: string }[];
export type Details = Summary & {
  archivedContacts?: string[];
  attributes: Fields;
  tags: Entity[];
  contacts: string[];
  url: string;
  people?: Person[];
  recipients?: Headers;
  related: (Target & {
    title: string;
    state: string;
    linked?: boolean;
    contact?: boolean;
    kind?: string;
    updatedAt?: string;
  })[];
  history: Receipt[];
};
export type Conversation = { details: Details | null; parts: Part[]; next: number | null; count: number | null };
export const modes = ["reply", "note", "chat"] as const;
export type Mode = (typeof modes)[number];
export type Work = {
  suggestion?: { name: string; text: string; at: string } | null;
  own: {
    kind: "favorite" | "draft" | "pin" | "presence";
    key: string;
    data: {
      text?: string;
      marks?: import("@agenteschat/ui/support-writing").Mark[];
      revision?: string;
      version?: number;
      mode?: Mode | "view";
    };
    actor: string;
    at: string;
  }[];
  chat: { id: string; actor: string; at: string; text: { text: string; mentions: string[]; parent?: string } }[];
  before: string | null;
};
export type FileToSend = { name: string; type: string; data: string };
export type Action = { kind: string; marks?: import("@agenteschat/ui/support-writing").Mark[]; [k: string]: unknown };
export type Intent = Target & { id: string; bulk: boolean; action: Action };
export type Review = Intent & {
  impact?: {
    subject: string;
    destination?: string;
    at?: number | null;
    excerpt?: string;
    moves?: { conversations?: number; tickets?: number; calls?: number; notes?: number; tags?: number };
    before?: Fields;
  };
  recipients?: { to: Person[]; cc: Person[]; bcc: Person[] };
  headers?: Headers;
  mergeTarget?: {
    title: string;
    externalId: string;
    state: string;
    channel: string;
    updated: number;
    contacts: string[];
  } | null;
  customerFields?: string[];
  ticketType?: string | null;
  stateLabel?: { name: string; external: string };
  workspace: string;
  audience: "customer" | "intercom" | "workflow";
  channel: string;
  contacts: string[];
  sender: string;
  senderId: string;
  shared: boolean;
  title: string;
  destination: string | null;
  confirmation: string;
};
export type Receipt = {
  id: string;
  action: string;
  externalId: string;
  state: string;
  senderId: string;
  providerId: string | null;
  reason: string | null;
  updatedAt: string;
  actor?: string;
};
export type Lookup<T> =
  | { state: "ready"; value: T }
  | { state: "unavailable" | "forbidden" | "missing" | "denied" | "unauthorized" };
export type Contact = {
  card: Lookup<{
    canSeeMerges?: boolean;
    externalId: string;
    name: string;
    email?: string;
    phone?: string;
    external?: string | null;
    tags: Entity[];
    location?: Fields;
    attributes?: Fields;
  }>;
  companies?: Lookup<Company[]> | null;
  segments: Lookup<Entity[]> | null;
  notes: Lookup<{ id: string; body: string; at: number }[]> | null;
};
export type Company = Entity & { website?: string; industry?: string; size?: number };
export type AttributeField = {
  id?: string;
  system?: boolean;
  requiredByCustomer?: boolean;
  description?: string;
  name: string;
  required?: boolean;
  type?: string;
  visible?: boolean;
  values?: string[];
  supported?: boolean;
};
export type Resource = Entity &
  AttributeField & {
    description?: string;
    states?: Entity[];
    url?: string;
    body?: string;
    local?: boolean;
    available?: string[];
    category?: string;
    fields?: AttributeField[];
    type?: string;
    values?: string[];
    supported?: boolean;
  };
export type ResourceKind = "articles" | "tags" | "macros" | "types" | "attributes" | "companies";
export const tasks = ["summarize", "investigate", "draft", "improve", "translate", "suggest", "mention"] as const;
export type Task = (typeof tasks)[number];
export type Answer = {
  name: string;
  agentId: string;
  text: string;
  events: number;
  clipped: boolean;
  task: Task;
  proposal?: string;
};
export type Reference = { type: string; id: string; name: string; number?: number; url?: string; channelId?: string };
export type Links = { links: Reference[]; destinations: (Entity & { layout: string; visibility: string })[] };
export type Escalation = {
  target: Reference & {
    visibility?: string;
    audience?: { directMembers: number; channelAgents: number; eligibleRoles: number };
  };
  intent: Action;
  token: string;
};
export type ToolSpec = {
  label?: string;
  name: string;
  mode: "read" | "review";
  input: Record<string, string>;
  roles: string[];
  reviewers: string[];
};
export type ConnectorTool = {
  name: string;
  uri: string | null;
  app: boolean;
  model: boolean;
  read: boolean;
  label: string;
  fields: string[];
  required: string[];
};
export type Interface = {
  id?: string;
  name: string;
  revision: number;
  connectorId: string;
  enabled: boolean;
  options: {
    entry: string;
    tools: ToolSpec[];
    fields: string[];
    allowText: boolean;
    order: number;
    height: number;
    load: "manual" | "onOpen";
    collapsed: boolean;
  };
};
export type Catalog = { sources: Entity[]; installed: (Interface & { id: string })[] };
export type Placement = Entity & {
  revision: number;
  entry: string;
  order: number;
  height: number;
  collapsed: boolean;
  load: "manual" | "onOpen";
  tools: { name: string; label?: string; appOnly?: boolean; mode: "read" | "review"; fields: string[] }[];
};
export type Frame = {
  html?: string;
  result: { content: string; data: Record<string, unknown> };
  input: Record<string, string>;
  entry: string;
};
export type PanelRequest = {
  label?: string;
  id: string;
  name: string;
  userId: string;
  assistantId: string | null;
  expiresAt: string;
  tool: string;
  state: string;
  mine: boolean;
  canCancel: boolean;
};
export type Decision = {
  label?: string;
  id?: string;
  token?: string;
  tool: string;
  destination: string;
  arguments: Fields;
  assistantId: string | null;
  operatorId?: string;
  expiresAt: number;
  mine?: boolean;
  state?: string;
};
