import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { upsertMessage } from "../lib/timeline";
import type { ConnectionStatus } from "../realtime/connection";
import { keys, ME_HASH } from "./keys";
import type { Me, Message } from "./types";

interface Waiting {
  orgId: string;
  message: Message;
  /** On its way, its answer not here yet: kept in case the page or the app goes before it comes, and shown as sending. */
  going?: true;
}

/** Where the outbox is kept between loads: the tab's session storage on the web, a file on the phone. Never throws. */
export interface OutboxStorage {
  read(): string | null;
  write(value: string): void;
}

/** Every message of mine without the server's answer: the ones on their way (`going`) and the ones that wait. */
let waiting: readonly Waiting[] = [];
let storage: OutboxStorage | null = null;
const listeners = new Set<() => void>();

function set(next: readonly Waiting[]) {
  waiting = next;
  storage?.write(JSON.stringify(next));
  for (const l of listeners) l();
}

/** What `value` holds, of what `flushOutbox` can send and isn't here already. */
function readable(value: string | null): Waiting[] {
  let saved: unknown;
  try {
    saved = JSON.parse(value ?? "[]");
  } catch {
    saved = [];
  }
  // One it can't read would stop every message behind it, and a file saved by another version of the app may hold
  // anything. One that was on its way waits now: whether it got there, nobody here knows (its `clientId` does).
  return (Array.isArray(saved) ? (saved as Partial<Waiting>[]) : []).flatMap((w) =>
    typeof w?.orgId === "string" &&
    typeof w.message?.clientId === "string" &&
    typeof w.message.channelId === "string" &&
    typeof w.message.body === "string" &&
    typeof w.message.author?.id === "string" &&
    !waiting.some((held) => held.message.clientId === w.message?.clientId)
      ? [{ orgId: w.orgId, message: { ...w.message, local: "failed" } satisfies Message }]
      : [],
  );
}

/**
 * My messages that wait for the connection (`sendWaits`): "sai quando a conexão voltar" instead of "Não enviada".
 * One outbox for the whole app, each message its local copy as it was sent, so they go out again from whatever
 * screen is open (`flushOutbox`), with the same `clientId`, which the server writes once.
 */
export const outbox = {
  /**
   * My message (its local copy) goes out now, in `orgId`: kept from this moment, so a reload or the system closing the
   * app before the answer sends it again instead of losing it. It doesn't wait (`has`, `of`) unless `add` says so.
   */
  sending(orgId: string, message: Message) {
    const clientId = message.clientId;
    if (!clientId || outbox.has(clientId)) return;
    set([...waiting.filter((w) => w.message.clientId !== clientId), { orgId, message, going: true }]);
  },
  /** My message (its local copy) waits, in `orgId`, in the place it was sent. */
  add(orgId: string, message: Message) {
    if (!message.clientId || outbox.has(message.clientId)) return;
    const kept: Waiting = { orgId, message: { ...message, local: "failed" } };
    const sent = waiting.some((w) => w.message.clientId === message.clientId);
    set(sent ? waiting.map((w) => (w.message.clientId === message.clientId ? kept : w)) : [...waiting, kept]);
  },
  /** The server answered, whatever it said: nothing of it is kept. */
  remove(clientId: string) {
    if (waiting.some((w) => w.message.clientId === clientId))
      set(waiting.filter((w) => w.message.clientId !== clientId));
  },
  /** What a waiting message got done so far (the phone's files that went up), kept in its place in the line. */
  update(clientId: string, message: Message) {
    if (!outbox.has(clientId)) return;
    set(waiting.map((w) => (w.message.clientId === clientId ? { ...w, message: { ...message, local: "failed" } } : w)));
  },
  has: (clientId: string | null | undefined) =>
    Boolean(clientId) && waiting.some((w) => !w.going && w.message.clientId === clientId),
  /** What waits in an organization, in the order it was sent. */
  of: (orgId: string) => waiting.flatMap((w) => (w.orgId === orgId && !w.going ? [w.message] : [])),
  get size() {
    return waiting.filter((w) => !w.going).length;
  },
  /** Takes in what another page of this browser left behind as it closed (`value`, as it was kept), mine alone. */
  adopt(value: string | null, me: string) {
    const left = readable(value).filter((w) => w.message.author.id === me);
    if (left.length > 0) set([...left, ...waiting]);
    return left.length;
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /**
   * Keeps the outbox in `store` from now on, with what waited there before (a reload, the app's restart). Mine
   * alone: it empties when the signed-in person leaves `qc` (sign-out, another sign-in, a 401). Returns the stop.
   */
  keep(qc: QueryClient, store: OutboxStorage) {
    const kept = readable(store.read());
    storage = store;
    set([...waiting, ...kept]);
    const off = qc.getQueryCache().subscribe((event) => {
      if (event.type === "removed" && event.query.queryHash === ME_HASH) set([]);
    });
    return () => {
      off();
      if (storage === store) storage = null;
    };
  },
  /** What waits in one conversation, for a list just read that doesn't hold it (`showsTo`: left by a page that closed). */
  in: (orgId: string, channelId: string) => outbox.of(orgId).filter((m) => m.channelId === channelId),
  /** Puts what waits back in its conversation's list when that list is there (restored from the device's snapshot). */
  show(qc: QueryClient) {
    for (const { orgId, message } of waiting) {
      if (!showsTo(qc, message)) continue;
      qc.setQueryData<Message[]>(
        keys.messages(orgId, message.channelId),
        (list) => list && upsertMessage(list, message),
      );
    }
  },
};

/** Whether a waiting message is of whoever is signed in: someone else here before them may have left theirs. */
export const showsTo = (qc: QueryClient, waits: Message) => {
  const me = qc.getQueryData<Me | null>(keys.me);
  return me === undefined || me?.user.id === waits.author.id;
};

const noop = () => {};
const skipOutbox = () => noop;
const notWaiting = () => false;

/** Only a locally failed message can be waiting. A page of delivered rows needs no outbox listeners. */
export function useWaiting(clientId: string | null | undefined) {
  return useSyncExternalStore(
    clientId ? outbox.subscribe : skipOutbox,
    clientId ? () => outbox.has(clientId) : notWaiting,
    notWaiting,
  );
}

/** Between tries while the connection stays open and only the proxy in front of the server answers. */
export const OUTBOX_RETRY_MS = 10_000;

/**
 * Runs `send` (true while something still waits) each time the connection opens, and again every `every` ms while
 * it stays open and something waits: the server may answer only through its proxy for a while without the socket
 * dropping (stuck, or restarting behind a proxy that holds the socket). Returns the stop.
 */
export function keepSending(
  connection: { readonly status: ConnectionStatus; onStatus(listener: (status: ConnectionStatus) => void): () => void },
  send: () => Promise<boolean>,
  every = OUTBOX_RETRY_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const later = () => {
    if (timer === null && !stopped && connection.status === "open" && outbox.size > 0) timer = setTimeout(run, every);
  };
  function run() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (stopped || connection.status !== "open") return;
    void send().then((waits) => {
      if (waits) later();
    });
  }
  const offStatus = connection.onStatus((status) => {
    if (status === "open") run();
  });
  // A send that failed again with the socket still open: another try in a while.
  const offOutbox = outbox.subscribe(later);
  run();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    offStatus();
    offOutbox();
  };
}
