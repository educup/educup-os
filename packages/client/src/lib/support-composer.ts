import { useCallback, useEffect, useRef, useState } from "react";
import { newClientId } from "../api/queries";
import type { DeskApi, OpenCase } from "./support-desk";
import { type FileToSend, type Mode, modes, type Target, type Work } from "./support-types";
import { deliveryMarks, rebaseMarks, type Written } from "./support-writing";

export type Draft = Written & {
  revision: string | null;
  dirty: boolean;
  conflict: boolean;
  failed: boolean;
  attachments: FileToSend[];
  options: string[];
};
const empty = (): Draft => ({
  text: "",
  marks: [],
  revision: null,
  dirty: false,
  conflict: false,
  failed: false,
  attachments: [],
  options: [],
});
interface Entry {
  value: Draft;
  timer?: ReturnType<typeof setTimeout>;
  active?: Promise<boolean>;
  remote?: Draft;
  chatId?: string;
}
type SaveResult = { saved: true; revision: string | null };
type Changed = () => void;
// One shelf per signed-in workspace/account view. Never serialize messages or
// attachments to localStorage. A late save can update only its own subject and mode.
export class DraftShelf {
  private audiences = new Map<string, Mode>();
  audience(id: string) {
    return this.audiences.get(id) ?? "reply";
  }
  selectAudience(id: string, next: Mode) {
    this.audiences.set(id, next);
  }
  private records = new Map<string, Entry>();
  private watchers = new Set<Changed>();
  constructor(private api: DeskApi) {}
  watch(listener: Changed) {
    this.watchers.add(listener);
    return () => {
      this.watchers.delete(listener);
    };
  }
  private notify() {
    for (const listener of this.watchers) listener();
  }
  private entry(key: string, mode: Mode) {
    const id = JSON.stringify([key, mode]);
    let current = this.records.get(id);
    if (!current) {
      current = { value: empty() };
      this.records.set(id, current);
    }
    return current;
  }
  read(key: string, mode: Mode) {
    return this.entry(key, mode).value;
  }
  receive(s: Target, work: Work) {
    for (const mode of modes) {
      const entry = this.entry(s.externalId, mode);
      const server = work.own.find((e) => e.kind === "draft" && e.key === mode);
      const remote = {
        ...empty(),
        text: server?.data.text ?? "",
        marks: mode === "note" ? (server?.data.marks ?? []) : [],
        revision: server?.data.revision ?? null,
      };
      if (entry.active || remote.revision === entry.value.revision) continue;
      entry.remote = remote;
      if (
        entry.value.dirty &&
        (remote.text !== entry.value.text || JSON.stringify(remote.marks) !== JSON.stringify(entry.value.marks))
      )
        entry.value.conflict = true;
      else entry.value = { ...remote, attachments: entry.value.attachments, options: entry.value.options };
    }
    this.notify();
  }
  resolve(s: Target, mode: Mode, keep: boolean) {
    const entry = this.entry(s.externalId, mode);
    if (!entry.remote) return;
    entry.value = keep
      ? { ...entry.value, revision: entry.remote.revision, conflict: false, failed: false, dirty: true }
      : entry.remote;
    entry.remote = undefined;
    this.notify();
    if (keep) void this.flush(s, mode);
  }
  edit(s: Target, mode: Mode, patch: Partial<Pick<Draft, "text" | "marks" | "options" | "attachments">>) {
    const entry = this.entry(s.externalId, mode);
    const marks =
      mode !== "note"
        ? []
        : (patch.marks ?? (patch.text === undefined ? entry.value.marks : rebaseMarks(entry.value, patch.text)));
    entry.value = { ...entry.value, ...patch, marks, dirty: true, failed: false };
    if (mode === "chat") entry.chatId = undefined;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.flush(s, mode), 450);
    this.notify();
  }
  async flush(s: Target, mode: Mode): Promise<boolean> {
    const entry = this.entry(s.externalId, mode);
    clearTimeout(entry.timer);
    if (entry.active) {
      if (!(await entry.active)) return false;
      return this.flush(s, mode);
    }
    const local = entry.value;
    if (local.conflict) return false;
    if (!local.dirty) return true;
    const save = this.api
      .post<SaveResult>(
        "work",
        {
          kind: "draft",
          mode,
          text: local.text,
          ...(local.marks.length ? { marks: local.marks } : {}),
          previous: local.revision,
        },
        { externalId: s.externalId, version: s.version },
      )
      .then(({ revision }) => {
        entry.value = {
          ...entry.value,
          revision,
          dirty: entry.value.text !== local.text || JSON.stringify(entry.value.marks) !== JSON.stringify(local.marks),
          failed: false,
        };
        return true;
      })
      .catch(() => {
        entry.value = { ...entry.value, failed: true };
        return false;
      })
      .finally(() => {
        entry.active = undefined;
        this.notify();
      });
    entry.active = save;
    return save;
  }
  flushAll(s: Target) {
    for (const mode of modes) void this.flush(s, mode);
  }
  async chat(s: Target, mentions: string[], parent?: string) {
    const entry = this.entry(s.externalId, "chat");
    const text = entry.value.text.trim();
    if (!text || !(await this.flush(s, "chat"))) return false;
    const id = entry.chatId ?? newClientId();
    entry.chatId = id;
    await this.api.post(
      "work",
      { kind: "chat", id, text, mentions, parent },
      { externalId: s.externalId, version: s.version },
    );
    if (entry.value.text.trim() === text) {
      this.edit(s, "chat", { text: "" });
      await this.flush(s, "chat");
    }
    return true;
  }
  delivered(s: Target, mode: Mode, body: string, marks?: Written["marks"]) {
    const entry = this.entry(s.externalId, mode);
    if (
      body.trim() !== entry.value.text.trim() ||
      JSON.stringify(marks ?? []) !== JSON.stringify(deliveryMarks(entry.value).marks ?? [])
    )
      return;
    clearTimeout(entry.timer);
    entry.value = empty();
    this.notify();
  }
}
export function useComposer(item: OpenCase, shelf: DraftShelf) {
  const { query, record, latest } = item;
  const [mode, setMode] = useState<Mode>(() => shelf.audience(query.externalId));
  const [mentions, mention] = useState<string[]>([]);
  const [parent, replyTo] = useState<string>();
  const [, changed] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const last = useRef("view");
  useEffect(() => shelf.watch(() => changed((n) => n + 1)), [shelf]);
  useEffect(() => {
    if (latest) shelf.receive(query, latest);
  }, [query, latest, shelf]);
  useEffect(
    () => () => {
      shelf.flushAll(query);
    },
    [shelf, query],
  );
  const presence = useCallback(
    (mode: string) => {
      last.current = mode;
      void record({ kind: "presence", mode }).catch(() => {});
    },
    [record],
  );
  useEffect(() => {
    presence("view");
    const id = setInterval(() => presence(last.current), 30000);
    return () => {
      clearInterval(id);
      presence("leave");
    };
  }, [presence]);
  const draft = shelf.read(query.externalId, mode);
  const edit = (text: string) => shelf.edit(query, mode, { text });
  const switchTo = (next: Mode) => {
    void shelf.flush(query, mode);
    shelf.selectAudience(query.externalId, next);
    setMode(next);
    presence("view");
  };
  const copyToReply = (text: string) => {
    shelf.edit(query, "reply", { text });
    switchTo("reply");
  };
  const sendChat = async () => {
    if (pending.current || mode !== "chat") return;
    pending.current = true;
    setBusy(true);
    try {
      if (await shelf.chat(query, mentions, parent)) {
        mention([]);
        replyTo(undefined);
        await item.work.refetch();
      } else await item.work.refetch();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const save = async () => {
    const done = await shelf.flush(query, mode);
    if (!done) await item.work.refetch();
    return done;
  };
  const review = async () => {
    if (mode === "chat" || !draft.text.trim() || !(await save())) return;
    return {
      kind: mode,
      body: draft.text,
      attachments: draft.attachments,
      ...(mode === "reply"
        ? { options: draft.options }
        : {
            ...deliveryMarks(draft),
            ...(draft.marks.length ? { draftRevision: shelf.read(query.externalId, mode).revision ?? undefined } : {}),
          }),
    };
  };
  return {
    mode,
    draft,
    reply: shelf.read(query.externalId, "reply"),
    edit,
    write: (change: Written) => shelf.edit(query, mode, change),
    switchTo,
    copyToReply,
    review,
    save,
    sendChat,
    mentions,
    mention,
    parent,
    replyTo,
    busy,
    presence,
    enabled: !!latest && !busy,
    resolve: (keep: boolean) => shelf.resolve(query, mode, keep),
    files: (attachments: FileToSend[]) => shelf.edit(query, mode, { attachments }),
    quick: (options: string[]) => shelf.edit(query, "reply", { options }),
  };
}
export type Composer = ReturnType<typeof useComposer>;
