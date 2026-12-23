import {
  forgetRefusedRevision,
  type Message,
  mayReviseMessage,
  messageEditFiles,
  queueMessageAck,
  receiptGroups,
  refusedRevision,
  useApi,
  useMessageHistory,
  useRevise,
  useUploadFile,
} from "@agenteschat/client";
import { saveErrorText } from "@agenteschat/client/lib/errors";
import { Button, Checkbox, Dialog, DialogBody, DialogFooter, Icon, MessageRowContext, Textarea } from "@agenteschat/ui";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import "./message-history.css";
import { UploadButton } from "./artifacts/Upload";
import { observeMessage } from "./message-exposure";
import { useOrg } from "./org-context";

/**
 * Says that a message reached this person, and was seen once its row was on screen a moment. It draws nothing: only one
 * the reader may still edit has an element, which the composer's ArrowUp finds (`data-edit-own`), or one outside a row
 * of the kit's, to find its row by.
 */
export function MessageExposure({ message, edit }: { message: Message; edit?: () => void }) {
  const { org, me } = useOrg();
  const api = useApi();
  const ref = useRef<HTMLSpanElement>(null);
  const inRow = useContext(MessageRowContext);
  const editable = Boolean(edit && mayReviseMessage(message, me.user.id));
  const trigger = useEffectEvent(() => edit?.());
  useEffect(() => {
    const marker = ref.current;
    if (!marker || !editable) return;
    marker.addEventListener("edit-last-message", trigger);
    return () => marker.removeEventListener("edit-last-message", trigger);
  }, [editable]);
  // Snapshot the version at registration. Reactions and receipt updates must
  // not restart the dwell timer, and an old timer must never read a new edit.
  const currentMessage = useEffectEvent(() => message);
  const version = message.editedAt ?? message.createdAt;
  const eligible = !message.local && !message.deletedAt && message.author.id !== me.user.id;
  const receiptKey = eligible ? JSON.stringify([message.channelId, message.id, version]) : null;
  useEffect(() => {
    const row = (inRow ?? ref).current?.closest("[data-message-id]");
    if (!row || !receiptKey) return;
    const message = currentMessage();
    queueMessageAck(api, org.id, me.user.id, message, false);
    if (typeof IntersectionObserver === "undefined") return;
    return observeMessage(row, () => queueMessageAck(api, org.id, me.user.id, message, true));
  }, [api, org.id, me.user.id, receiptKey, inRow]);
  if (inRow && !editable) return null;
  return <span hidden ref={ref} data-edit-own={editable ? (message.threadId ?? message.channelId) : undefined} />;
}

/**
 * An edit's editor again (`open`), for one the server refused after it was saved and closed. Whoever wrote it may be in
 * another conversation by then, where no editor can open: it is said there, and what was written waits for them.
 */
export function useReopensEdit(open: (message: Message) => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return (message: Message) => (here.current ? open(message) : toast.show(t("messageHistory.error"), "error"));
}

export function MessageHistoryDialog({
  message,
  editing,
  close,
  reopen,
}: {
  message: Message;
  editing: boolean;
  close: () => void;
  /** The server refused the edit, saved and closed by then: the editor again, on this message as it is now. */
  reopen: (message: Message) => void;
}) {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  // What was written the last time, when the server didn't take it.
  const [again] = useState(() => (editing ? refusedRevision(message.id) : undefined));
  const [body, setBody] = useState(again?.input.body ?? message.body);
  const [notify, setNotify] = useState(again?.input.notify ?? false);
  const [files, setFiles] = useState(() => again?.input.files ?? messageEditFiles(message));
  const { history } = useMessageHistory(org.id, message, !editing);
  const revise = useRevise(org.id, message, reopen);
  const upload = useUploadFile(org.id);
  const busy = upload.isPending;
  const leave = () => {
    forgetRefusedRevision(message.id);
    close();
  };
  // The conversation says it at once, as it does a message sent.
  const save = () => {
    const attachments = files.map((f) => f.id);
    const was = messageEditFiles(message).map((f) => f.id);
    const same = body.trim() === message.body.trim() && attachments.join() === was.join();
    leave();
    if (!same) revise({ body, notify, attachments, files });
  };
  const words = useRef<HTMLTextAreaElement>(null);
  const started = useRef(false);
  const time = (at: string) => new Date(at).toLocaleString(i18n.language);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) leave();
      }}
      title={t(editing ? "messageHistory.edit" : "messageHistory.info")}
      closeLabel={t("common.close")}
      initialFocus={editing ? words : undefined}
    >
      <DialogBody>
        {editing ? (
          <>
            <Textarea
              ref={words}
              // It opens on the words, ready to go on after the last one.
              onFocus={(e) => {
                if (started.current) return;
                started.current = true;
                e.currentTarget.setSelectionRange(body.length, body.length);
              }}
              aria-label={t("messageHistory.edit")}
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
            {files.map((file) => (
              <div key={file.id}>
                {file.title}{" "}
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => setFiles((items) => items.filter((f) => f.id !== file.id))}
                >
                  {t("messageHistory.remove")}
                </Button>
              </div>
            ))}
            {files.length < 10 && (
              <UploadButton
                label={t("messageHistory.attach")}
                busy={busy}
                multiple={false}
                onFiles={([file]) => {
                  if (file)
                    upload.mutate(
                      { file, channelId: message.channelId },
                      { onSuccess: (saved) => setFiles((items) => [...items, { id: saved.id, title: saved.title }]) },
                    );
                }}
              />
            )}
            <p>
              <label htmlFor="notify-edit">
                <Checkbox id="notify-edit" checked={notify} onCheckedChange={setNotify} /> {t("messageHistory.notify")}
              </label>
            </p>
          </>
        ) : history.isError ? (
          <p>{t("messageHistory.load")}</p>
        ) : history.data?.versions.length ? (
          history.data.versions.map((v) => (
            <section className="receipt-version" key={v.version}>
              <div className="receipt-version__date">
                <strong>{t("messageHistory.version")}</strong>
                <time className="small muted" dateTime={v.version}>
                  {time(v.version)}
                </time>
              </div>
              {v.body !== null && <p dir="auto">{v.body}</p>}
              {v.attachments.length > 0 && (
                <p>
                  {t("messageHistory.files")} · {v.attachments.length}
                </p>
              )}
              {v.readers.length === 0 ? (
                <p className="small muted">{t("messageHistory.unknown")}</p>
              ) : (
                receiptGroups(v.readers, v.version, i18n.language).map(({ status, rows }) => (
                  <div className="receipt-group" key={status}>
                    <h4>
                      <Icon
                        name={status === "read" ? "checks" : status === "delivered" ? "check" : "waiting"}
                        size={16}
                      />
                      {t(`messageHistory.${status}`)}
                      <span className="muted">{rows.length}</span>
                    </h4>
                    <ul>
                      {rows.map((r) => (
                        <li key={r.userId}>
                          <bdi>{r.name}</bdi>
                          {r.at && (
                            <time className="small muted" dateTime={r.at} title={time(r.at)}>
                              {r.time}
                            </time>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </section>
          ))
        ) : history.isPending ? null : (
          <p>{t("messageHistory.unknown")}</p>
        )}
      </DialogBody>
      {editing && (
        <DialogFooter
          note={upload.isError ? t("messageHistory.error") : again ? saveErrorText(t, again.error) : undefined}
        >
          <Button disabled={busy} onClick={leave}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={busy || (!body.trim() && !files.length)} onClick={save}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      )}
    </Dialog>
  );
}
