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
  type Setup,
  type Work,
} from "@agenteschat/client/lib/support-types";
import { ADA_ID } from "../fake-api";

export const inboxId = "00000000-0000-4000-8000-000000008532";
export const inbox2 = "00000000-0000-4000-8000-000000008533";
export const caseId = "275";
const shipment = "Missing course receipt";
const operator = { id: "6", name: "Mira" };
const now = 1798250200;
const admin = { ...operator, has_inbox_seat: true };
const dir = { admins: [admin], teams: [{ id: "4", name: "Help" }], me: admin };
export const sampleAccount = (connectionId = inboxId): Account => {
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
  const contacts = ["99"];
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
  const panels: Placement[] = [];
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
        return as({ state: "ready", value: [] });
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
      case "history":
        return as([]);
      case "queue":
        return as({
          items: structuredClone(data),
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
          next: null,
          asOf: account.lastSuccess,
          stale: false,
        });
      case "current":
        return as({ externalId: r.externalId, version: r.version });
      case "detail": {
        const details: Details = {
          ...r,
          attributes: { subject: "Education" },
          tags: [{ id: "1", name: "Class" }],
          contacts,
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
        const action = json as { kind: string; mode: string; text: string; id: string };
        if (action.kind === "draft") {
          const revision = crypto.randomUUID();
          current.own = current.own.filter((v) => !(v.kind === "draft" && v.key === action.mode));
          current.own.push({
            kind: "draft",
            key: action.mode,
            data: { text: action.text, revision, version: r.version },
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
      case "resources":
        return as({ state: "ready", value: [{ id: "4", name: "Greeting", body: "Thank you for asking!" }] });
      case "contact":
        return as({
          card: { state: "ready", value: contact },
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
      case "reports":
        return as({
          rows: [{ id: "u-walter", replies: 7, closed: 2, outbound: 1, notes: 3 }],
          since: new Date(now * 1000).toISOString(),
        });
      case "workload":
        return as({ asOf: account.lastSuccess, rows: [] });
      default:
        throw Error("Missing fixture " + path);
    }
  };
  api.supportDesk = call;
  return {
    calls,
    assistant(respond: typeof answer) {
      answer = respond;
    },
    preferences,
    rows,
    parts,
    related,
    contacts,
    panels,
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
