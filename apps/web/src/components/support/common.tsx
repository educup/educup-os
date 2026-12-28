import { errorText } from "@agenteschat/client/lib/errors";
import { human, supportText, type TextFor, type Word } from "@agenteschat/client/lib/support-words";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Select,
  SettingRow,
  Textarea,
} from "@agenteschat/ui";
import { type ReactNode, useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function useLabels() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const l = useMemo(() => supportText(locale), [locale]);
  const message = useCallback((e: unknown) => errorText(t, e), [t]);
  const time = (d: number | string | null | undefined) =>
    d
      ? new Date(typeof d === "number" ? d * 1000 : d).toLocaleString(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : l("noTime");
  const shortTime = (seconds: number | null) => {
    if (!seconds) return l("noTime");
    const date = new Date(seconds * 1000);
    const now = new Date();
    return date.toLocaleString(
      locale,
      date.toDateString() === now.toDateString()
        ? { hour: "numeric", minute: "2-digit" }
        : {
            day: "numeric",
            month: "short",
            ...(now.getFullYear() !== date.getFullYear() ? { year: "numeric" as const } : {}),
          },
    );
  };
  return { l, locale, message, time, shortTime, show: (key: string) => human(l, key) };
}
export function useAction() {
  const [error, update] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const { message } = useLabels();
  const run = useCallback(
    async (job: () => Promise<unknown>) => {
      if (lock.current) return;
      lock.current = true;
      update("");
      setBusy(true);
      try {
        await job();
      } catch (e) {
        update(message(e));
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [message],
  );
  return { busy, error, run, clear: () => update("") };
}
export function Alert({ value }: { value?: string }) {
  return value ? (
    <p role="alert" className="sd-warning">
      {value}
    </p>
  ) : null;
}
export function Bar({ children }: { children: ReactNode }) {
  return <div className="sd-bar">{children}</div>;
}
export function Stack({ children }: { children: ReactNode }) {
  return <div className="sd-stack">{children}</div>;
}
export function Check({
  title,
  checked,
  change,
  disabled = false,
  hint,
}: {
  title: string;
  checked: boolean;
  change: (value: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <SettingRow title={title} htmlFor={id} sub={hint}>
      <Checkbox id={id} checked={checked} onCheckedChange={change} disabled={disabled} />
    </SettingRow>
  );
}
export type Option = { value: string; label: string };
export function Choice({
  label,
  value,
  items,
  change,
  disabled,
}: {
  label: string;
  value: string;
  items: Option[];
  change: (v: string) => void;
  disabled?: boolean;
}) {
  const absent = "~none";
  return (
    <Field label={label}>
      <Select
        placeholder={label}
        value={value || absent}
        disabled={disabled}
        onValueChange={(key) => change(key === absent ? "" : key)}
        options={items.map((i) => ({ ...i, value: i.value || absent }))}
      />
    </Field>
  );
}
export function Line({
  label,
  value,
  change,
  lines = 0,
  type = "text",
  limit = 6000,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
  lines?: number;
  type?: "text" | "search" | "date" | "time" | "number" | "datetime-local";
  limit?: number;
}) {
  return (
    <Field label={label}>
      {lines ? (
        <Textarea value={value} rows={lines} maxLength={limit} onChange={(e) => change(e.target.value)} />
      ) : (
        <Input type={type} value={value} maxLength={limit} onChange={(e) => change(e.target.value)} />
      )}
    </Field>
  );
}
export function Options({
  label,
  value,
  items,
  change,
}: {
  label: string;
  value: string[];
  items: Option[];
  change: (v: string[]) => void;
}) {
  const [filter, search] = useState("");
  const { l } = useLabels();
  const match = filter.trim().toLocaleLowerCase();
  return (
    <div className="sd-stack">
      <strong>{label}</strong>
      {items.length > 8 && <Line type="search" label={label} value={filter} change={search} />}
      <div className="sd-list">
        {items
          .filter((i) => !match || i.label.toLocaleLowerCase().includes(match))
          .slice(0, 100)
          .map((i) => (
            <Check
              title={i.label}
              key={i.value}
              checked={value.includes(i.value)}
              change={(next) => change(next ? [...value, i.value] : value.filter((id) => id !== i.value))}
            />
          ))}
        {!items.length && <small>{l("empty")}</small>}
      </div>
    </div>
  );
}
export const options = (keys: readonly Word[], l: TextFor) => keys.map((value) => ({ value, label: l(value) }));
export const named = (items: readonly { id: string; name?: string | null }[]) =>
  items.map((i) => ({ value: i.id, label: i.name || i.id }));
export const choiceOf = (label: string) => ({ value: "", label });
export function Modal({
  title,
  children,
  close,
  actions,
  small = false,
  description,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  actions?: ReactNode;
  small?: boolean;
  description?: string;
}) {
  const { l } = useLabels();
  return (
    <Dialog
      open
      title={title}
      size={small ? "sm" : "lg"}
      description={description}
      closeLabel={l("dismiss")}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogBody>
        <div className="sd-stack">{children}</div>
      </DialogBody>
      <DialogFooter>
        <Button onClick={close}>{l(actions ? "cancel" : "back")}</Button>
        {actions}
      </DialogFooter>
    </Dialog>
  );
}
export function Values({ values }: { values: Record<string, unknown> }) {
  const { show } = useLabels();
  const pairs = Object.entries(values).filter(
    ([, v]) => v !== undefined && v !== null && v !== "" && typeof v !== "object",
  );
  return (
    <dl className="sd-values">
      {pairs.map(([key, value]) => (
        <div key={key}>
          <dt>{show(key)}</dt>
          <dd>{String(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
export function External({ url, children }: { url?: string | null; children: ReactNode }) {
  try {
    const target = new URL(url ?? "");
    if (target.protocol === "https:" && !target.username && !target.password)
      return (
        <a
          className="ac-link"
          href={target.href}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
        >
          {children}
        </a>
      );
  } catch {}
  return null;
}

/** Provider attachment rows may have duplicate file names. Count only sibling duplicates. */
export function identified<T extends { name: string }>(files: T[]) {
  const names = new Map<string, number>();
  return files.map((file) => {
    const n = names.get(file.name) ?? 0;
    names.set(file.name, n + 1);
    return { file, key: file.name + "#" + n };
  });
}
