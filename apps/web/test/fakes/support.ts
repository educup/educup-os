import type { ApiClient } from "@agenteschat/client";
import type { Question } from "@agenteschat/client/lib/support-panels";
import {
  type Account,
  type Details,
  type Frame,
  grants,
  type Intent,
  type Part,
  type Placement,
  type Preference,
  type Row,
  type ServiceReport,
  type Setup,
  type Work,
  type Workload,
} from "@agenteschat/client/lib/support-types";
import type { RelatedChange } from "@agenteschat/ui/support-activity";
import { ADA_ID } from "../fake-api";

export const inboxId = "00000000-0000-4000-8000-000000008532";
export const inbox2 = "00000000-0000-4000-8000-000000008533";
export const caseId = "275";
const shipment = "Missing course receipt";
const operator = { id: "6", name: "Mira" };
const now = 1798250200;
const admin = { ...operator, has_inbox_seat: true };
export const sampleAccount = (connectionId = inboxId): Account => {
  const me = { ...admin };
  const dir = { admins: [me], teams: [{ id: "4", name: "Help" }], me };
  const policy = {
    userId: ADA_ID,
    providerAdminId: "6",
    roleIds: [],
    queueIds: ["team:4", "unassigned"],
    grants: [...grants],
    useSharedSender: false,
  };
  return {
    connectionId,
    label: connectionId === inboxId ? "School" : "Music",
    appId: "sample",
    region: "us",
    enabled: true,
    complete: true,
    revision: 1,
    lastSuccess: new Date(now * 1000).toISOString(),
    nextAttempt: null,
    errorCode: null,
    policy,
    personal: true,
    canWrite: true,
    sender: "Mira",
    shared: false,
    assistant: true,
    panels: [],
    teams: dir.teams,
    admins: dir.admins,
    admin: {
      dir,
      settings: {
        mappings: [policy],
        writes: true,
        escalationChannels: [],
        includeContacts: true,
        includeTickets: true,
        fields: ["externalId"],
        historyDays: 0,
        panels: [],
      },
      replySlaMinutes: 20,
      retentionDays: 30,
      webhook: "https://api.example.org/sample",
    },
  };
};
function row(id: string, title: string): Row {
  return {
    externalId: id,
    version: 1,
    kind: "conversation",
    title,
    state: "open",
    team: "team:4",
    admin: "6",
    updated: now,
    created: now - 3600,
    waiting: now - 100,
    snooze: null,
    priority: "urgent",
    channel: "chat",
    sla: "active",
    slaDueAt: null,
    slaName: "Classroom",
    ticket: null,
    ai: false,
    aiOutcome: null,
    unread: false,
    favorite: false,
    preview: "Where can I find a copy?",
    customer: "Jas",
    attachments: false,
    replySeconds: null,
    closeSeconds: null,
  };
}
export function sampleSupport(api: ApiClient) {
  const rows = [row(caseId, shipment), row("300", "Reset my progress")];
  const account = sampleAccount();
  const parts: Part[] = [];
  const related: Details["related"] = [];
  const changes: RelatedChange[] = [];
  const contacts = ["99"];
  let profileNoteDeleted = false;
  const contact = {
    name: "Jas Student",
    externalId: "99",
    tags: [],
    email: undefined as string | undefined,
    external: undefined as string | undefined,
  };
  const accounts = [account, sampleAccount(inbox2)];
  const work: Work = { own: [], chat: [], before: null };
  const preferences: Preference[] = [];
  const calls: { connection: string; path: string; json: unknown }[] = [];
  const searches: { source: string; query: string }[] = [];
  const panels: Placement[] = [];
  const panelActivity = { error: undefined as Error | undefined };
  const report: ServiceReport = {
    rows: [{ id: "u-walter", replies: 7, closed: 2, outbound: 1, notes: 3 }],
    asOf: account.lastSuccess,
    since: new Date(now * 1000).toISOString(),
  };
  const workload: Workload = { asOf: account.lastSuccess, rows: [] };
  const dayRequests: number[] = [];
  const paging = { size: 0 };
  let renderPanel: ((connection: string, id: string) => Promise<Frame>) | undefined;
  let answer: (request: Question) => Promise<string> = async ({ task, rewrite }) => {
    if (task === "summarize") return "The customer needs a copy of their receipt. We still need the purchase date.";
    if (task === "suggest") return "Check the purchase date before sending another receipt.";
    if (task === "investigate") return "The receipt may be in the spam folder. Check the address first.";
    if (task === "mention") return "Ask for the date, not the card number.";
    if (task === "translate") return "¿Dónde puedo encontrar el recibo?";
    if (task === "improve")
      return rewrite === "shorter" ? "Check your inbox." : "You can find your receipt in your inbox.";
    return "Here is how to find your receipt.";
  };
  let allow = true;
  let policy: Setup | undefined;
  const workById = new Map([[caseId, work]]);
  const call = async <T>(
    _orgId: string,
    segments: readonly string[],
    options?: Parameters<ApiClient["supportDesk"]>[2],
  ): Promise<T> => {
    const connection = segments[0] ?? "";
    const path = segments.slice(1).join("/");
    const json = options?.json;
    calls.push({ connection, path, json });
    const as = <K>(v: K) => v as unknown as T;
    if (!segments.length)
      return as({ items: allow ? accounts : [], manage: allow, oauth: true, privateInstall: false });
    if (!allow) throw Error("No access");
    if (connection === "preview") {
      policy = json as Setup;
      return as({
        policy,
        workspace: "School",
        sender: admin.name,
        token: "approval",
        estimated: 3,
        since: new Date(now * 1000).toISOString(),
      });
    }
    if (connection === "apply" && policy) {
      account.revision++;
      account.enabled = policy.enabled;
      return as({ revision: account.revision });
    }
    const id = String(options?.query?.externalId ?? "");
    const data = connection === inbox2 ? [row(caseId, "Piano class")] : rows;
    const r = data.find((i) => i.externalId === id) ?? data[0];
    if (!r) throw Error("No conversation");
    switch (path) {
      case "facets":
        return as({
          tags: [{ id: "1", name: "Class" }],
          channels: ["chat", "email"],
          attributes: ["Subject", "Language"],
        });
      case "people": {
        const term = (json as { text: string }).text.toLowerCase();
        return as(
          [
            { name: "Jas Student", email: "jas@example.org", version: 1, id: "p1", externalId: caseId },
            { name: "Pat Example", email: "pat@example.org", version: 1, id: "p2", externalId: "300" },
          ].filter((v) => v.name.toLowerCase().includes(term)),
        );
      }
      case "archive":
        return as(
          (json as { operation: string }).operation === "find" ? { items: [], next: null } : { parts: [], next: null },
        );
      case "handling":
        return as({
          available: true,
          periods: [
            { team: "team:4", start: (now - 350) * 1000, end: null },
            { team: "team:4", start: (now - 2800) * 1000, end: (now - 2320) * 1000 },
          ],
        });
      case "side-threads":
        return as({ state: "ready", value: [] });
      case "preferences": {
        if (connection !== inboxId) return as([]);
        if (!json) return as(structuredClone(preferences));
        const update = json as Preference | { kind: "removeView"; key: string };
        const key = update.kind === "preferences" ? "ui" : update.key;
        const before = preferences.findIndex((v) => v.key === key && v.owner === ADA_ID);
        if (before !== -1) preferences.splice(before, 1);
        if (update.kind !== "removeView")
          preferences.push({
            ...structuredClone(update),
            key,
            owner: ADA_ID,
            shared: update.kind === "view" && update.shared,
          });
        return as({ saved: true });
      }
      case "panels":
        return as([...panels]);
      case "panels/open":
        if (!renderPanel) throw new Error("No fixture");
        return as(await renderPanel(connection, id));
      case "panels/activity":
        if (panelActivity.error) throw panelActivity.error;
        return as([]);
      case "history":
        return as([]);
      case "queue": {
        const offset = Number((json as { cursor?: { key: number } })?.cursor?.key ?? 0);
        const end = offset + (paging.size || data.length);
        return as({
          items: structuredClone(data.slice(offset, end)),
          counts: {
            all: data.length,
            mentions: 0,
            created: 0,
            favorites: data.filter((v) => v.favorite).length,
            unassigned: data.filter((x) => !x.admin).length,
            mine: data.filter((x) => x.admin === "6").length,
            sharedInbox: data.filter((x) => x.admin === account.sharedAdminId).length,
            unanswered: data.filter((x) => x.waiting).length,
            tickets: 0,
          },
          next: end < data.length ? { key: end, id: data[end - 1]?.externalId } : null,
          asOf: account.lastSuccess,
          stale: false,
        });
      }
      case "current":
        return as({ externalId: r.externalId, version: r.version });
      case "activity":
        return as(changes);
      case "detail": {
        const details: Details = {
          ...r,
          attributes: { subject: "Education" },
          tags: [{ id: "1", name: "Class" }],
          contacts,
          people: contacts.includes(contact.externalId)
            ? [{ id: contact.externalId, name: contact.name, email: contact.email, tags: contact.tags }]
            : [],
          url: "https://app.intercom.com/conversation/" + id,
          related: id === caseId ? related : [],
          history: [],
        };
        return as({
          details,
          count: id === caseId && parts.length ? parts.length : 1,
          next: null,
          parts:
            id === caseId && parts.length
              ? parts
              : [
                  {
                    id: "p1",
                    at: now,
                    changed: now,
                    redacted: false,
                    type: "comment",
                    role: "user",
                    authorId: "99",
                    author: r.customer,
                    body: connection === inbox2 ? "Play the next song" : r.preview,
                    ai: false,
                    translations: {},
                    attachments: [],
                  },
                ],
        });
      }
      case "work": {
        const current = workById.get(id) ?? { own: [], chat: [], before: null };
        workById.set(id, current);
        if (!json) return as({ ...current });
        const action = json as {
          kind: string;
          mode: string;
          text: string;
          marks?: Work["own"][number]["data"]["marks"];
          id: string;
        };
        if (action.kind === "draft") {
          const revision = crypto.randomUUID();
          current.own = current.own.filter((v) => !(v.kind === "draft" && v.key === action.mode));
          current.own.push({
            kind: "draft",
            key: action.mode,
            data: { text: action.text, marks: action.marks, revision, version: r.version },
            actor: ADA_ID,
            at: new Date(now * 1000).toISOString(),
          });
          return as({ saved: true, revision });
        }
        if (action.kind === "chat") {
          current.chat = [
            ...current.chat,
            {
              id: action.id,
              actor: ADA_ID,
              at: new Date(now * 1000).toISOString(),
              text: { text: action.text, mentions: [] },
            },
          ];
          return as({ saved: true, id: action.id });
        }
        return as({ saved: true });
      }
      case "resources": {
        const source = String(options?.query?.source ?? "");
        const query = String(options?.query?.query ?? "");
        searches.push({ source, query });
        const entry =
          source === "articles"
            ? { id: "8", name: "Finding your receipt", url: "https://example.org/receipt" }
            : { id: "4", name: "Greeting", body: "Thank you for asking!" };
        return as({ state: "ready", value: entry.name.toLowerCase().includes(query.toLowerCase()) ? [entry] : [] });
      }
      case "profile-activity":
        if (profileNoteDeleted && options?.query?.kind !== "merges") return as({ items: [], next: null });
        return as(
          options?.query?.kind === "merges"
            ? { items: [{ id: "412", role: "lead", at: 1748880000 }], next: null }
            : options?.query?.after
              ? { items: [{ id: "43", author: "Ken", body: "Earlier note", at: 1748808300 }], next: null }
              : {
                  items: [
                    {
                      id: "44",
                      author: "Kai",
                      body: options?.query?.company ? "Authorized school contact" : "Call in the afternoon",
                      at: 1748880000,
                    },
                  ],
                  next: "2",
                },
        );
      case "contact":
        return as({
          card: {
            state: "ready",
            value: { ...contact, canSeeMerges: account.policy?.rights?.includes("mergeContacts") },
          },
          companies: account.dataFields?.includes("companies")
            ? { state: "ready", value: [{ id: "academy", name: "Academy" }] }
            : null,
          segments: null,
          notes: null,
        });
      case "links":
        return as({ links: [], destinations: [] });
      case "read": {
        const read = r.externalId === id && r.version === options?.query?.version;
        if (read) r.unread = false;
        return as({ read });
      }
      case "assistant": {
        const q = json as Question;
        return as({
          name: "Guide",
          task: q.task,
          text: await answer(q),
          events: q.shareContext ? 1 : 0,
          clipped: false,
        });
      }
      case "review": {
        const value = json as Intent;
        const current = data.find((i) => i.externalId === value.externalId);
        const inbox = accounts.find((a) => a.connectionId === connection);
        if (!current || !inbox || value.externalId === "300") throw Error("Changed");
        const kind = value.action.kind;
        const audience =
          kind === "reply" || kind === "outbound" ? "customer" : kind === "note" ? "intercom" : "workflow";
        return as({
          ...value,
          ...(kind === "profileNoteDelete"
            ? { impact: { subject: contact.name, excerpt: "Call in the afternoon", at: 1748880000 } }
            : kind === "contactBlock" || kind === "contactDelete" || kind === "contactNote"
              ? { impact: { subject: contact.name + " · " + contact.externalId } }
              : {}),
          workspace: inbox.label,
          sender: inbox.sender,
          senderId: operator.id,
          shared: inbox.shared,
          contacts: audience === "customer" && current.customer ? [current.customer] : [],
          title: current.title,
          channel: kind === "outbound" ? value.action.channel : current.channel,
          audience,
          confirmation: "approval",
        });
      }
      case "execute": {
        const { request, confirmation } = json as { request: Intent; confirmation: string };
        if (confirmation !== "approval") throw Error("Not reviewed");
        if (request.action.kind === "profileNoteDelete" && request.action.id === "44") profileNoteDeleted = true;
        return as({ state: "done", externalId: request.externalId, id: request.id, action: request.action.kind });
      }
      case "health":
        return as({
          failed: [],
          pending: 0,
          code: null,
          lastSuccess: account.lastSuccess,
          retry: null,
          watermark: null,
        });
      case "interfaces":
        return as({ sources: [], installed: [] });
      case "service":
        return as({
          profile: { mode: "auto" },
          people: [
            {
              id: "u-walter",
              name: "Ana QA",
              state: "available",
              queues: ["team:4", "unassigned"],
              load: 1,
              full: false,
            },
            { id: "peer", name: "Mary QA", state: "away", queues: ["team:4"], full: false },
          ],
        });
      case "owner":
        r.ownerId = (json as { userId: string | null }).userId;
        r.version++;
        return as({ externalId: r.externalId, version: r.version });
      case "availability":
        return as({ saved: true });
      case "reports": {
        const days = Number(options?.query?.days ?? 30);
        dayRequests.push(days);
        const until = Date.parse(account.lastSuccess ?? report.since);
        return as({
          ...report,
          since: new Date(until - days * 86400000).toISOString(),
          until: new Date(until).toISOString(),
        });
      }
      case "team-metrics":
        return as({ available: true, asOf: account.lastSuccess, rows: [{ admin: "6", open: 9, idle: 3, snoozed: 2 }] });
      case "workload":
        return as({ ...workload, asOf: account.lastSuccess });
      default:
        throw Error("Missing fixture " + path);
    }
  };
  api.supportDesk = call;
  return {
    calls,
    searches,
    assistant(respond: typeof answer) {
      answer = respond;
    },
    preferences,
    rows,
    parts,
    related,
    changes,
    contacts,
    panels,
    panelActivity,
    report,
    workload,
    dayRequests,
    paging,
    contact,
    enableRouting() {
      if (!account.policy) throw Error();
      account.policy.userId = "u-walter";
      account.policy.deskRole = "operator";
      account.policy.rights = [];
      account.policy.providerAdminId = null;
      account.shared = true;
      account.personal = false;
      account.service = { first: 15, next: 30, resolution: 1440, capacity: 10, automatic: true };
      account.admin = undefined;
    },
    enableReports() {
      this.enableRouting();
      if (!account.policy) throw Error();
      account.policy.deskRole = "supervisor";
      account.policy.rights = ["teamReports"];
      report.totals = {
        cases: 927,
        replies: 38,
        timely: 29,
        first: 858000,
        resolution: 2400000,
        resolved: 7,
        onTarget: 7,
        overdue: 26,
        rating: 3,
        positive: 17,
        stars: 37,
      };
      report.insights = {
        scores: [10, 7, 5, 3, 12],
        chat: 625,
        email: 246,
        activity: [100, 153, 147, 125, 238, 164].map((count, i) => ({
          start: new Date((now - 86400 * 5 * (6 - i)) * 1000).toISOString(),
          end: new Date((now - 86400 * 5 * (5 - i)) * 1000).toISOString(),
          count,
        })),
      };
      report.rows.push({ id: "peer", replies: 12, closed: 5, outbound: 0, notes: 4 });
      workload.rows.push(
        {
          team: "team:4",
          admin: "6",
          active: 52,
          waiting: 27,
          overdue: 19,
          unowned: 4,
          count: 827,
          medianReply: 87,
          medianClose: 1800,
        },
        {
          team: "team:4",
          admin: null,
          active: 11,
          waiting: 9,
          overdue: 7,
          unowned: 3,
          count: 100,
          medianReply: null,
          medianClose: null,
        },
      );
    },
    panel(load: NonNullable<typeof renderPanel>) {
      for (const inbox of accounts) inbox.panels.push("sample");
      panels.push({
        id: "sample",
        name: "Receipts",
        entry: "receipt_summary",
        revision: 1,
        order: 0,
        height: 200,
        collapsed: false,
        load: "onOpen",
        tools: [{ name: "receipt_summary", mode: "read", fields: ["receipt"] }],
      });
      renderPanel = load;
    },
    account,
    work,
    revoke: () => {
      allow = false;
    },
  };
}
