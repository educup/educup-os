import { useTeam } from "@agenteschat/client";
import { type Composer, type DraftShelf, useComposer } from "@agenteschat/client/lib/support-composer";
import { type OpenCase, type Queue, useCase, useReview } from "@agenteschat/client/lib/support-desk";
import {
  type FileToSend,
  type Mode,
  modes,
  type Part,
  type Target,
  type Task,
} from "@agenteschat/client/lib/support-types";
import { Button, Field, Input, Textarea } from "@agenteschat/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { LoadingList } from "@/components/Loading";
import { ActionDialog, Library, LinkDialog } from "./Actions";
import { Alert, Bar, External, identified, Line, Modal, Options, Stack, useAction, useLabels } from "./common";
import { CaseDetails } from "./Details";
import { OperationReview } from "./Review";

const shortcuts = [
  ["reply", "R"],
  ["note", "N"],
  ["macros", "#"],
  ["assistant", "Ctrl /"],
  ["draft", "Ctrl J"],
  ["search", "Ctrl P"],
  ["close", "Ctrl Shift Y"],
  ["snooze", "Z"],
  ["commands", "Ctrl K"],
  ["help", "?"],
] as const;
type Command = (typeof shortcuts)[number][0];
type DialogName = "actions" | "snooze" | "macros" | "articles" | "help" | "links";
type Props = {
  queue: Queue;
  target: Target;
  shelf: DraftShelf;
  newer: boolean;
  refresh: () => Promise<void>;
  open: (v?: Target) => void;
  find: () => void;
  details: boolean;
  focus: "case" | "details";
  jump: (v: "case" | "details") => void;
  resize: ReactNode;
};
export function CaseRoom({ queue: q, target, shelf, newer, refresh, open, find, details, focus, jump, resize }: Props) {
  const item = useCase(q, target);
  const composer = useComposer(item, shelf);
  const { l, time, show, message } = useLabels();
  const [dialog, display] = useState<DialogName>();
  const [text, setText] = useState("");
  const [command, filter] = useState("");
  const [tab, choose] = useState<"details" | "assistant">("details");
  const [translated, setTranslated] = useState("");
  const [task, setTask] = useState<Task>("summarize");
  const { run, error, busy } = useAction();
  const { account } = q;
  const { history, details: d } = item;
  const { mode, draft } = composer;
  const review = useReview(q.api, JSON.stringify([target.externalId, target.version, account.revision, mode]));
  const entry = useRef<HTMLTextAreaElement>(null);
  const [expanded, expand] = useState(false);
  const permitted = (grant: "triage" | "chat" | "reply" | "note" | "share") => account.policy?.grants.includes(grant);
  const canTriage = !!d && d.kind === "conversation" && account.canWrite && permitted("triage") && !newer;
  const chooseAudience = (value: Mode) => {
    review.cancel();
    composer.switchTo(value);
    entry.current?.focus();
  };
  const assistant = (next: Task) => {
    if (!account.assistant) return;
    choose("assistant");
    setTask(next);
    jump("details");
  };
  const suggest = (value: string) => {
    if (value.trim()) setText(value);
  };
  const resolve = (name: Command) => {
    display(undefined);
    filter("");
    switch (name) {
      case "reply":
      case "note":
        chooseAudience(name);
        break;
      case "close":
        if (canTriage) void run(() => review.prepare([target], { kind: "close" }));
        break;
      case "snooze":
        if (canTriage) display("snooze");
        break;
      case "search":
        find();
        break;
      case "macros":
        display("macros");
        break;
      case "draft":
        assistant("draft");
        break;
      case "assistant":
        assistant("investigate");
        break;
      case "help":
      case "commands":
        display("help");
        break;
    }
  };
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.altKey ||
        dialog ||
        text ||
        review.batch ||
        review.busy ||
        document.querySelector('.ac-dialog__scrim, [aria-modal="true"]')
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.closest("input, textarea, select, [role=textbox], [role=combobox]") || e.target.isContentEditable)
      )
        return;
      const key = e.key.toLowerCase();
      const action: Command | undefined =
        e.metaKey || e.ctrlKey
          ? e.shiftKey
            ? key === "y"
              ? "close"
              : undefined
            : ({ "/": "assistant", j: "draft", p: "search", k: "commands" } as const)[key as "j"]
          : ({ r: "reply", n: "note", "#": "macros", z: "snooze", "?": "help" } as const)[key as "r"];
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      resolve(action);
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  });
  const play = async () => {
    if (mode === "chat") {
      await composer.sendChat();
      return;
    }
    const action = await composer.review();
    if (action) await review.prepare([target], action);
  };
  const favorite = item.latest?.own.some((v) => v.kind === "favorite") ?? false;
  const friendlyName = account.admins.find((a) => a.id === d?.admin)?.name ?? l("unassigned");
  const canSend =
    !!d &&
    !newer &&
    !!permitted(mode) &&
    (mode === "chat" || account.canWrite) &&
    !busy &&
    composer.enabled &&
    !review.busy &&
    !draft.conflict &&
    !(mode === "reply" && d.ticket && d.ticket.category !== "Customer");
  if (!d)
    return (
      <section className="sd-room sd-empty">
        {history.isPending ? (
          <LoadingList />
        ) : (
          <Stack>
            <Alert value={message(history.error)} />
            <Button onClick={() => void refresh()}>{l("refreshCase")}</Button>
          </Stack>
        )}
        <Button variant="ghost" onClick={() => open()}>
          {l("back")}
        </Button>
      </section>
    );
  return (
    <>
      <section className="sd-room" aria-label={l("conversation")}>
        <header className="sd-tools">
          <Bar>
            <Button size="sm" variant="ghost" icon="chevronLeft" onClick={() => open()}>
              {l("back")}
            </Button>
            <strong>{d.title}</strong>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={favorite}
              disabled={!item.latest}
              onClick={() =>
                void run(async () => {
                  await item.record({ kind: "favorite", active: !favorite });
                  await item.work.refetch();
                  await q.query.refetch();
                })
              }
            >
              {favorite ? "★ " : "☆ "}
              {l("favorite")}
            </Button>
          </Bar>
          <small>
            {d.externalId} · {d.channel} · {show(d.state)} · {friendlyName} ·{" "}
            {account.teams.find((t) => "team:" + t.id === d.team)?.name ?? d.team}
            {d.slaDueAt && " · " + l("sla") + " " + time(d.slaDueAt)}
          </small>
          <Bar>
            {canTriage && (
              <Button
                size="sm"
                onClick={() =>
                  void run(() => review.prepare([target], { kind: d.state === "closed" ? "open" : "close" }))
                }
              >
                {l(d.state === "closed" ? "reopen" : "close")}
              </Button>
            )}
            {canTriage && d.state === "open" && (
              <Button size="sm" onClick={() => display("snooze")}>
                {l("snooze")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => display("actions")}>
              {l("actions")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                choose("details");
                jump("details");
              }}
            >
              {l("details")}
            </Button>
            {account.assistant && (
              <Button size="sm" variant="ghost" onClick={() => assistant("summarize")}>
                {l("assistant")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => display("help")}>
              {l("commands")}
            </Button>
          </Bar>
        </header>
        {newer && (
          <Bar>
            <span className="sd-warning">{l("newer")}</span>
            <Button size="sm" onClick={() => void refresh()}>
              {l("refreshCase")}
            </Button>
          </Bar>
        )}
        <div className="sd-history">
          {mode !== "chat" && d.ticket && (
            <div className="sd-card">
              <strong>
                {d.ticket.category} · {d.ticket.number}
              </strong>
              <span>
                {d.ticket.type} · {d.ticket.state}
              </span>
            </div>
          )}
          {mode === "chat" ? (
            <Discussion item={item} composer={composer} />
          ) : (
            <>
              {item.parts.map((p) => (
                <Message
                  key={p.id}
                  part={p}
                  translate={
                    account.assistant
                      ? () => {
                          setTask("translate");
                          choose("assistant");
                          jump("details");
                          setTranslated(p.body);
                        }
                      : undefined
                  }
                />
              ))}
              {history.hasNextPage && (
                <Button onClick={() => void history.fetchNextPage()} loading={history.isFetchingNextPage}>
                  {l("more")}
                </Button>
              )}
              {!item.parts.length && <p>{l("empty")}</p>}
            </>
          )}
        </div>
        <div data-audience={mode} className="sd-composer">
          <Bar>
            {modes.map((m) => (
              <Button
                size="sm"
                variant={mode === m ? "well" : "ghost"}
                aria-pressed={mode === m}
                key={m}
                disabled={!permitted(m)}
                onClick={() => chooseAudience(m)}
              >
                {l(m)}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => expand(!expanded)}>
              {l(expanded ? "collapse" : "expand")}
            </Button>
          </Bar>
          <div className="sd-audience">
            {l(mode === "reply" ? "replyInfo" : mode === "note" ? "noteInfo" : "chatInfo")}
            {mode !== "chat" && account.sender && " · " + account.sender}{" "}
            {mode !== "chat" && !account.canWrite && l("readOnly")}
          </div>
          <Presence item={item} />
          {draft.conflict && (
            <Stack>
              <span className="sd-warning">{l("conflict")}</span>
              <Bar>
                <Button onClick={() => composer.resolve(false)}>{l("remote")}</Button>
                <Button onClick={() => composer.resolve(true)}>{l("keep")}</Button>
              </Bar>
            </Stack>
          )}
          {draft.failed && (
            <Bar>
              <span className="sd-warning">{l("unsaved")}</span>
              <Button onClick={() => void composer.save()}>{l("retry")}</Button>
            </Bar>
          )}
          <Textarea
            ref={entry}
            aria-label={l(mode)}
            placeholder={l("compose")}
            value={draft.text}
            maxLength={25000}
            disabled={!composer.enabled || !permitted(mode)}
            rows={expanded ? 9 : 3}
            onChange={(e) => composer.edit(e.target.value)}
            onFocus={() => composer.presence(mode)}
            onBlur={() => composer.presence("view")}
          />
          {mode === "chat" && <TeamMentions item={item} composer={composer} />}
          {mode !== "chat" && <Attachments composer={composer} />}
          <div className="sd-bar sd-send">
            {mode !== "chat" && (
              <Button size="sm" variant="ghost" onClick={() => display("macros")}>
                {l("macros")}
              </Button>
            )}
            {mode !== "reply" && draft.text.trim() && permitted("reply") && (
              <Button size="sm" variant="ghost" onClick={() => suggest(draft.text)}>
                {l("copyReply")}
              </Button>
            )}
            {draft.dirty && !draft.failed && <small>{l("saving")}</small>}
            <Button
              size="sm"
              variant="primary"
              loading={busy || composer.busy}
              disabled={!canSend || !draft.text.trim()}
              onClick={() => void run(play)}
            >
              {mode === "chat" ? l("sendChat") : l("review") + " · " + l(mode)}
            </Button>
          </div>
          <Alert value={error || (item.work.isError ? message(item.work.error) : "")} />
        </div>
      </section>
      {(details || focus === "details") && (
        <aside className="sd-side" aria-label={l("details")}>
          {resize}
          <div className="sd-side-scroll">
            <Bar>
              <Button
                size="sm"
                onClick={() => {
                  jump("case");
                  if (details && window.innerWidth > 1199)
                    void run(() => q.changeLayout({ ...q.layout, details: false }));
                }}
              >
                {l("back")}
              </Button>
              <Button size="sm" variant="ghost" aria-pressed={tab === "details"} onClick={() => choose("details")}>
                {l("details")}
              </Button>
              {account.assistant && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-pressed={tab === "assistant"}
                  onClick={() => choose("assistant")}
                >
                  {l("assistant")}
                </Button>
              )}
            </Bar>
            <CaseDetails
              item={item}
              details={d}
              open={open}
              task={tab === "assistant" ? task : undefined}
              changeTask={setTask}
              translated={translated}
              compose={suggest}
              draft={mode === "reply" ? draft.text : ""}
              escalate={() => display("links")}
              articles={() => display("articles")}
            />
          </div>
        </aside>
      )}
      {dialog === "help" && (
        <Modal small title={l("help")} close={() => display(undefined)}>
          <Line label={l("commands")} value={command} change={filter} type="search" />
          {shortcuts
            .filter(([k]) => l(k).toLowerCase().includes(command.trim().toLowerCase()))
            .map(([k, key]) => (
              <Button variant="ghost" key={k} onClick={() => resolve(k)}>
                {l(k)} · {key}
              </Button>
            ))}
        </Modal>
      )}
      {(dialog === "actions" || dialog === "snooze") && (
        <ActionDialog
          item={item}
          data={d}
          close={() => display(undefined)}
          review={review}
          snooze={dialog === "snooze"}
          link={() => display("links")}
          article={() => display("articles")}
          disabled={newer}
        />
      )}
      {(dialog === "macros" || dialog === "articles") && (
        <Library
          item={item}
          source={dialog}
          close={() => display(undefined)}
          insert={(value) => {
            composer.edit(draft.text ? draft.text + "\n" + value : value);
            display(undefined);
          }}
        />
      )}
      {dialog === "links" && <LinkDialog item={item} close={() => display(undefined)} />}
      {text && (
        <Modal
          title={l("copyReply")}
          close={() => setText("")}
          actions={
            <Button
              disabled={!permitted("reply")}
              variant="primary"
              onClick={() => {
                composer.copyToReply(text);
                setText("");
                jump("case");
              }}
            >
              {l("replaceReply")}
            </Button>
          }
        >
          <strong>
            {l("replyInfo")} · {d.title}
          </strong>
          <div className="sd-copy">{text}</div>
        </Modal>
      )}
      <OperationReview
        control={review}
        finished={(outcomes, choices) => {
          for (const r of choices)
            if (
              (r.action.kind === "note" || r.action.kind === "reply") &&
              typeof r.action.body === "string" &&
              outcomes.some((o) => o.receipt?.id === r.id && o.state === "done")
            )
              shelf.delivered(target, r.action.kind, r.action.body);
          void q.query.refetch();
        }}
      />
    </>
  );
}
function Message({ part: p, translate }: { part: Part; translate?: () => void }) {
  const { l, time, show } = useLabels();
  const [load, see] = useState<string>();
  return (
    <article
      className="sd-message"
      data-kind={
        p.type === "note"
          ? "note"
          : p.role === "admin"
            ? "staff"
            : p.role === "user" || p.role === "lead"
              ? "customer"
              : "event"
      }
    >
      <small>
        {p.redacted ? l("redacted") : p.author || p.role || l("system")} ·{" "}
        {p.type === "note" ? l("note") : show(p.type)} · {time(p.at)}
      </small>
      {!p.redacted && (
        <>
          <div className="sd-copy">{p.body}</div>
          {p.attachments.map((a) => (
            <div key={a.url} className="sd-attachment">
              <External url={a.url}>{a.name}</External>
              {/^image\/(png|jpeg|gif|webp)$/.test(a.mime) && (
                <Button size="sm" variant="link" onClick={() => see(load === a.url ? undefined : a.url)}>
                  {l("preview")}
                </Button>
              )}
              {load === a.url && <img loading="lazy" alt={a.name} src={a.url} referrerPolicy="no-referrer" />}
            </div>
          ))}
          {Object.entries(p.translations).map(([key, value]) => (
            <p className="sd-copy" key={key}>
              {key} · {value}
            </p>
          ))}
          {translate && p.body && (
            <Button size="sm" variant="link" onClick={translate}>
              {l("translate")}
            </Button>
          )}
        </>
      )}
    </article>
  );
}
function Presence({ item }: { item: OpenCase }) {
  const { l, show } = useLabels();
  const others = item.latest?.own.filter((v) => v.kind === "presence" && v.actor !== item.queue.userId) ?? [];
  const team = useTeam(item.queue.orgId);
  return others.length ? (
    <small>
      {l("presence")} ·{" "}
      {others
        .map((v) => [team.data?.people.find((p) => p.id === v.actor)?.name, show(v.data.mode ?? "view")].join(" "))
        .join(", ")}
    </small>
  ) : null;
}
function Discussion({ item, composer }: { item: OpenCase; composer: Composer }) {
  const { l, time } = useLabels();
  const team = useTeam(item.queue.orgId);
  return (
    <Stack>
      <strong>{l("chatInfo")}</strong>
      {item.work.hasNextPage && (
        <Button size="sm" onClick={() => void item.work.fetchNextPage()}>
          {l("older")}
        </Button>
      )}
      {item.chat.map((m) => {
        const pinned = item.latest?.own.some((v) => v.kind === "pin" && v.key === m.id);
        return (
          <article className="sd-message" data-kind="chat" key={m.id}>
            <small>
              {team.data?.people.find((p) => p.id === m.actor)?.name ?? l("operator")} · {time(m.at)}
            </small>
            {m.text.parent && <blockquote>{item.chat.find((p) => p.id === m.text.parent)?.text.text}</blockquote>}
            <div className="sd-copy">{m.text.text}</div>
            <Bar>
              <Button size="sm" variant="link" onClick={() => composer.replyTo(m.id)}>
                {l("reply")}
              </Button>
              <Button
                size="sm"
                variant="link"
                aria-pressed={!!pinned}
                onClick={() =>
                  void item
                    .record({ kind: "pin", id: m.id, active: !pinned })
                    .then(() => item.work.refetch())
                    .catch(() => {})
                }
              >
                {l("favorite")}
              </Button>
            </Bar>
          </article>
        );
      })}
    </Stack>
  );
}
function TeamMentions({ item, composer: c }: { item: OpenCase; composer: Composer }) {
  const { l } = useLabels();
  const people = useTeam(item.queue.orgId).data?.people ?? [];
  const [open, toggle] = useState(false);
  return (
    <Stack>
      <Bar>
        <Button variant="link" size="sm" onClick={() => toggle(!open)}>
          {l("mentions")} · {c.mentions.length}
        </Button>
        {c.parent && (
          <Button variant="link" size="sm" onClick={() => c.replyTo(undefined)}>
            {l("cancel") + " · " + l("reply")}
          </Button>
        )}
      </Bar>
      {open && (
        <Options
          label={l("members")}
          value={c.mentions}
          items={people.filter((p) => p.id !== item.queue.userId).map((p) => ({ value: p.id, label: p.name }))}
          change={c.mention}
        />
      )}
    </Stack>
  );
}
function Attachments({ composer: c }: { composer: Composer }) {
  const { l } = useLabels();
  const [show, toggle] = useState(false);
  const [failed, fail] = useState(false);
  const { draft } = c;
  const add = async (files: File[]) => {
    fail(false);
    if (
      files.length + draft.attachments.length > 6 ||
      files.reduce((n, f) => n + f.size, 0) + draft.attachments.reduce((n, f) => n + f.data.length * 0.75, 0) >
        4 * 1024 * 1024
    ) {
      fail(true);
      return;
    }
    try {
      const added = await Promise.all(
        files.map(
          (f) =>
            new Promise<FileToSend>((resolve, reject) => {
              const r = new FileReader();
              r.onerror = reject;
              r.onload = () => resolve({ name: f.name, type: f.type, data: String(r.result).split(",")[1] ?? "" });
              r.readAsDataURL(f);
            }),
        ),
      );
      c.files([...draft.attachments, ...added]);
    } catch {
      fail(true);
    }
  };
  return (
    <>
      <Bar>
        <Button size="sm" variant="link" onClick={() => toggle(!show)}>
          {l("attach")}
          {c.mode === "reply" ? " · " + l("quick") : ""}
        </Button>
        {identified(draft.attachments).map(({ file: f, key }) => (
          <Button
            key={key}
            size="sm"
            variant="ghost"
            onClick={() => c.files(draft.attachments.filter((file) => file !== f))}
          >
            {l("remove")} · {f.name}
          </Button>
        ))}
      </Bar>
      {show && (
        <Stack>
          <Field label={l("files")}>
            <Input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,text/plain,text/csv,application/pdf,application/zip"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                void add(files);
              }}
            />
          </Field>
          <small>{l("filesHint")}</small>
          {c.mode === "reply" && (
            <Line
              label={l("quick")}
              value={draft.options.join("\n")}
              change={(v) => c.quick(v ? v.split("\n").slice(0, 5) : [])}
              lines={3}
              limit={404}
            />
          )}
        </Stack>
      )}
      {failed && <Alert value={l("filesHint")} />}
    </>
  );
}
