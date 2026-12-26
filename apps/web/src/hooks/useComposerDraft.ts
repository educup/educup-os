import {
  type ComposerDraft,
  type DraftBook,
  type DraftFile,
  readDraftBook,
  withDraft,
  withDraftFiles,
} from "@agenteschat/client/lib/composer-drafts";
import { forgetAllQuotes } from "@agenteschat/client/lib/quotes";
import { forgetReplyDrafts } from "@agenteschat/client/lib/reply-draft";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AuthClient } from "@/auth/client";
import { forgetComposerFiles } from "@/lib/composer-files";
import { forgetLeftOutboxes } from "@/lib/outbox-store";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { forgetFileDrafts } from "./useFileDraft";

/** How long typing settles before the text is written down (the last change is also written when leaving). */
const SAVE_DELAY_MS = 400;

const bookKey = (userId: string) => `${STORAGE_KEYS.composerDrafts}.${userId}`;

/** The text and the files this person left unsent in a conversation, from this browser's storage. */
export function readComposerDraft(userId: string, key: string): ComposerDraft | undefined {
  return readDraftBook(storage.get(bookKey(userId)), Date.now())[key];
}

/** Writes (or, blank, removes) one entry's text in this person's book of unsent texts; its files stay. */
export function writeComposerDraft(userId: string, key: string, text: string) {
  changeBook(userId, (book, now) => withDraft(book, key, text, now));
}

/** Writes what one conversation's composer added to its uploaded files or took out (`withDraftFiles`); its text stays. */
export function writeComposerDraftFiles(
  userId: string,
  key: string,
  before: readonly DraftFile[],
  after: readonly DraftFile[],
) {
  changeBook(userId, (book, now) => withDraftFiles(book, key, before, after, now));
}

function changeBook(userId: string, change: (book: DraftBook, now: number) => DraftBook) {
  const name = bookKey(userId);
  const now = Date.now();
  const next = change(readDraftBook(storage.get(name), now), now);
  if (Object.keys(next).length === 0) storage.remove(name);
  else storage.set(name, JSON.stringify(next));
}

/** Every person's unsent texts in this browser, and the files beside them, forgotten on sign-out. */
export function forgetComposerDrafts() {
  forgetComposerFiles();
  try {
    const prefix = `${STORAGE_KEYS.composerDrafts}.`;
    for (const name of Object.keys(localStorage)) if (name.startsWith(prefix)) storage.remove(name);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/** Signing out forgets every unsent text (and waiting file, and what each answered) in this browser too (it may be someone else's next). */
export function withComposerDraftsSignOut(auth: AuthClient): AuthClient {
  return {
    ...auth,
    signOut: async () => {
      forgetComposerDrafts();
      forgetFileDrafts();
      forgetReplyDrafts();
      forgetAllQuotes();
      forgetLeftOutboxes();
      await auth.signOut();
    },
  };
}

/** A composer's text as a store: the box reads it (`useDraftText`), what sends it reads it at that moment (`get`). */
export interface DraftStore {
  get(): string;
  set(next: string | ((old: string) => string)): void;
  subscribe(listener: () => void): () => void;
}

/** A draft kept in memory only; `onSet` hears each change. */
export function draftStore(initial: string, onSet?: (text: string) => void): DraftStore {
  let text = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => text,
    set(next) {
      const value = typeof next === "function" ? next(text) : next;
      if (value === text) return;
      text = value;
      onSet?.(value);
      for (const l of listeners) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * A composer's text that survives switching conversations and reloading: it starts from `handed` (text another
 * screen gave it, like ⌘K "Pedir a um agente") or what was left unsent here, and every change is written down
 * shortly after typing settles, at once when the conversation closes or the page goes away. Sending clears it the
 * same way, with the text set to "". A store, not state: a key typed draws the box (`useDraftText`), never the
 * conversation that holds it.
 */
export function useComposerDraft(userId: string, key: string, handed?: string): DraftStore {
  const pending = useRef<string | null>(handed ?? null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current === null) return;
    writeComposerDraft(userId, key, pending.current);
    pending.current = null;
  }, [userId, key]);
  const flushNow = useRef(flush);
  flushNow.current = flush;

  const [store] = useState(() =>
    draftStore(handed ?? readComposerDraft(userId, key)?.text ?? "", (value) => {
      pending.current = value;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => flushNow.current(), SAVE_DELAY_MS);
    }),
  );

  // Handed text replaces what was left here: written down at once, like any change.
  useEffect(() => {
    if (pending.current !== null) flush();
  }, [flush]);

  // The same conversation open in two tabs: what is sent, or typed, in one shows in the other while nobody has typed
  // there since. Left as it was, words already sent waited in the second box to be sent again.
  useEffect(() => {
    const name = bookKey(userId);
    const heard = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || (event.key !== null && event.key !== name)) return;
      const before = readDraftBook(event.oldValue, Date.now())[key]?.text ?? "";
      const now = readDraftBook(event.newValue, Date.now())[key]?.text ?? "";
      if (now === before || pending.current !== null || store.get() !== before) return;
      store.set(now);
      // It is written down already, by the tab that said it.
      pending.current = null;
    };
    window.addEventListener("storage", heard);
    return () => window.removeEventListener("storage", heard);
  }, [userId, key, store]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  return store;
}

/** The text in a draft, for what draws it: a change draws only the caller. */
export const useDraftText = (draft: DraftStore) => useSyncExternalStore(draft.subscribe, draft.get, draft.get);
