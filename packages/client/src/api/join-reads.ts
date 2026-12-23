import type { ReadAnswer } from "./http";

/**
 * The path (after `/api/app`) of the route each part of a boot (`GET …/boot`, ADR 0330) answers for. `{org}` and
 * `{channel}` are the boot's. As the app asks each one, its query in the same order: a part stands for that read alone.
 */
export const PART_PATHS: Record<string, string> = {
  channels: "{org}/channels?people=0",
  dms: "{org}/dms",
  agents: "{org}/agents?personal=1",
  formerAgents: "{org}/former-agents?personal=1",
  members: "{org}/members",
  roles: "{org}/roles",
  agentStatus: "{org}/agent-status",
  working: "{org}/active-runs",
  approvals: "{org}/approvals",
  notificationCount: "{org}/notifications/count",
  unreadThreads: "{org}/unread-threads",
  machineOutages: "{org}/machines/outages",
  sidebarView: "{org}/me/sidebar/view",
  agentGroups: "{org}/agent-groups",
  aiStatus: "{org}/ai-status",
  archivedChannels: "{org}/archived-channels",
  callsAvailable: "{org}/calls/available",
  computerSetup: "{org}/computer-setup",
  invitations: "{org}/invitations/all",
  machines: "{org}/machines",
  overview: "{org}/overview",
  people: "{org}/people",
  settings: "{org}/settings",
  sidebarItems: "{org}/me/sidebar",
  sidebarOrder: "{org}/me/sidebar/order",
  sidebarTools: "{org}/me/sidebar/tools",
  unreadTasks: "{org}/unread-tasks",
  waiting: "{org}/waiting",
  waitingNotifications: "{org}/notifications?filter=waiting&limit=50",
  wikiPages: "{org}/wiki/pages",
  wikiTitles: "{org}/wiki/pages?fields=titles",
  messages: "{org}/channels/{channel}/messages?limit=100&include=cards",
  threadLines: "{org}/channels/{channel}/threads?tab=all&limit=100&participants=faces",
  archivedThreadLines: "{org}/channels/{channel}/threads?tab=archived&limit=100&participants=faces",
  channelMembers: "{org}/channels/{channel}/members",
  channelFiles: "{org}/artifacts?channelId={channel}&limit=5&counts=0",
  consultations: "{org}/channels/{channel}/consultations",
  followUps: "{org}/channels/{channel}/follow-ups",
  pins: "{org}/channels/{channel}/pins",
  talkAsks: "{org}/channels/{channel}/talk-asks",
  models: "/models",
  webPush: "/push/web",
  speechKey: "/speech-key",
};

/** What a boot asks its parts with, for the paths above to be theirs. */
export const BOOT_QUERY = "personal=1&people=0";
/** The channels with their people, as an app that draws them asks (`channelPeople`): the same part, asked without `people=0`. */
const WHOLE_CHANNELS = "{org}/channels";

/** A refusal is the route's answer; what broke is asked again by its own route. */
export const partStands = (part: ReadAnswer | undefined) =>
  part && ((part.status >= 200 && part.status < 300) || part.status === 403 || part.status === 404) ? part : undefined;

const NAMES = new Map(Object.entries(PART_PATHS).map(([name, path]) => [path, name]));
/** Asked alone whatever goes with it: the conversation shows when they are here, and never waits for another list. */
const ALONE = new Set(["messages"]);
/** How long a server that refuses the joined read is asked route by route before it is tried again. */
const REFUSED_MS = 5 * 60_000;
/** An older server knows no such route, or refuses so much at once. */
const refused = (error: unknown) => [400, 404, 405].includes((error as { status?: number }).status ?? 0);

type Parts = Partial<Record<string, ReadAnswer>>;
interface Group {
  org: string;
  channel: string | null;
  /** The channels were asked for with their people. */
  people?: boolean;
  waiting: Map<string, ((answer: ReadAnswer | undefined) => void)[]>;
}

/**
 * The reads of one conversation (and those of one workspace) asked at the same moment, in one request: opening a
 * channel asked for its members, threads, questions, returns, pins and files each on its own. The boot leaves after the
 * last of them asked, so no answer is older than its own read's would be, and each part is answered by its own route's
 * handler, checks included. A read with no company, a part that broke and a server without the boot are no answer: the
 * read goes out by its own route, as ever.
 */
export function createReadJoiner(ask: (path: string) => Promise<{ parts: Parts }>, now: () => number = Date.now) {
  const groups = new Map<string, Group>();
  /** Parts the server left out of an answer: it doesn't know them. */
  const unknown = new Set<string>();
  let refusedUntil = 0;

  async function send(group: Group) {
    const names = [...group.waiting.keys()];
    let parts: Parts = {};
    if (names.length > 1) {
      const query = [
        group.channel === null ? (group.people ? "personal=1" : BOOT_QUERY) : `channelId=${group.channel}`,
        `parts=${encodeURIComponent(names.join(","))}`,
      ];
      try {
        parts = (await ask(`${group.org}/boot?${query.join("&")}`)).parts;
        for (const name of names) if (!parts[name]) unknown.add(name);
      } catch (error) {
        if (refused(error)) refusedUntil = now() + REFUSED_MS;
      }
    }
    for (const [name, waiting] of group.waiting) for (const answer of waiting) answer(partStands(parts[name]));
  }

  return {
    /** The answer this read shares with the others of its moment; undefined for one that is asked alone. */
    take(path: string): Promise<ReadAnswer | undefined> | undefined {
      const [, org, rest] = /^(\/api\/app\/organizations\/[^/?]+)(\/.*)$/.exec(path) ?? [];
      if (!org || !rest || now() < refusedUntil) return undefined;
      const channel = /^\/channels\/([^/?]+)\/|[?&]channelId=([^&]+)/.exec(rest);
      const id = channel?.[1] ?? channel?.[2] ?? null;
      const own = `{org}${id ? rest.replace(id, "{channel}") : rest}`;
      const name = own === WHOLE_CHANNELS ? "channels" : NAMES.get(own);
      if (!name || ALONE.has(name) || unknown.has(name)) return undefined;
      const key = `${org} ${id ?? ""}`;
      let group = groups.get(key);
      if (!group) {
        group = { org, channel: id, waiting: new Map() };
        groups.set(key, group);
        const leaving = group;
        setTimeout(() => {
          groups.delete(key);
          void send(leaving);
        }, 0);
      }
      if (own === WHOLE_CHANNELS) group.people = true;
      const { waiting } = group;
      return new Promise((answer) => {
        waiting.set(name, [...(waiting.get(name) ?? []), answer]);
      });
    },
  };
}

/**
 * The calls of one moment to a route that answers one thing at a time, as one to the route that answers `most` of them:
 * `ask` gets them in order and answers in it. Undefined for a call that went alone, or that got no answer (null, an
 * older server, a failure): it is made as ever.
 */
export function createCallJoiner<Call, Answer>(
  ask: (orgId: string, calls: Call[]) => Promise<(Answer | null)[]>,
  most: number,
  now: () => number = Date.now,
) {
  const groups = new Map<string, { call: Call; answer: (value: Answer | undefined) => void }[]>();
  let refusedUntil = 0;
  return (orgId: string, call: Call): Promise<Answer | undefined> | undefined => {
    if (now() < refusedUntil) return undefined;
    let group = groups.get(orgId);
    if (!group || group.length >= most) {
      group = [];
      groups.set(orgId, group);
      const leaving = group;
      setTimeout(async () => {
        if (groups.get(orgId) === leaving) groups.delete(orgId);
        let answers: (Answer | null)[] = [];
        if (leaving.length > 1)
          answers = await ask(
            orgId,
            leaving.map((g) => g.call),
          ).catch((error) => {
            if (refused(error)) refusedUntil = now() + REFUSED_MS;
            return [];
          });
        for (const [i, g] of leaving.entries()) g.answer(answers[i] ?? undefined);
      }, 0);
    }
    const mine = group;
    return new Promise((answer) => mine.push({ call, answer }));
  };
}
