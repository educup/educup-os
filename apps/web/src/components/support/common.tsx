import { errorText } from "@agenteschat/client/lib/errors";
import { human, supportDates, supportText, type TextFor, type Word } from "@agenteschat/client/lib/support-words";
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
import { type ComponentProps, type ReactNode, useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function useLabels() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const l = useMemo(() => supportText(locale), [locale]);
  const message = useCallback((e: unknown) => errorText(t, e), [t]);
  const { time, shortTime } = useMemo(() => supportDates(locale, l), [locale, l]);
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
export function More({ load, loading, older = false }: { load: () => unknown; loading: boolean; older?: boolean }) {
  const { l } = useLabels();
  const { run, busy, error } = useAction();
  const next = () => void run(async () => load());
  return (
    <div className="sd-load-more">
      <Button size="sm" onClick={next} loading={loading || busy} aria-busy={loading || busy}>
        {l(older ? "older" : "more")}
      </Button>
      <Alert value={error} />
    </div>
  );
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
    <SettingRow className="sd-check" title={title} htmlFor={id} sub={hint}>
      <Checkbox id={id} checked={checked} onCheckedChange={change} disabled={disabled} />
    </SettingRow>
  );
}
export function OrderRow({
  index,
  count,
  move,
  ...check
}: ComponentProps<typeof Check> & {
  index: number;
  count: number;
  move: (step: -1 | 1) => void;
}) {
  const { l } = useLabels();
  return (
    <div className="sd-sidebar-row">
      <Check {...check} />
      {([-1, 1] as const).map((step) => {
        const caption = l(step === -1 ? "moveUp" : "moveDown");
        return (
          <Button
            key={step}
            variant="ghost"
            size="sm"
            iconOnly
            icon={step === -1 ? "arrowUp" : "arrowDown"}
            disabled={check.disabled || index + step < 0 || index + step >= count}
            aria-label={caption + " · " + check.title}
            title={caption}
            onClick={() => move(step)}
          />
        );
      })}
    </div>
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
  placeholder,
  limit = 6000,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
  lines?: number;
  placeholder?: string;
  type?: "text" | "search" | "date" | "time" | "number" | "datetime-local";
  limit?: number;
}) {
  return (
    <Field label={label}>
      {lines ? (
        <Textarea value={value} rows={lines} maxLength={limit} onChange={(e) => change(e.target.value)} />
      ) : (
        <Input
          type={type}
          placeholder={placeholder}
          value={value}
          maxLength={limit}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </Field>
  );
}
export function Options({
  label,
  permissions = false,
  value,
  items,
  change,
}: {
  label: string;
  value: string[];
  items: Option[];
  permissions?: boolean;
  change: (v: string[]) => void;
}) {
  const [filter, search] = useState("");
  const [limit, setLimit] = useState(100);
  const { l } = useLabels();
  const searchable = items.length > (permissions ? 12 : 8);
  const match = searchable ? filter.trim().toLocaleLowerCase() : "";
  const matches = match ? items.filter((i) => i.label.toLocaleLowerCase().includes(match)) : items;
  return (
    <div className="sd-stack">
      {searchable ? (
        <Line
          type="search"
          placeholder={l("filterOptions")}
          label={permissions ? l("filterRights") : label}
          value={filter}
          change={(v) => {
            search(v);
            setLimit(100);
          }}
        />
      ) : permissions ? null : (
        <strong>{label}</strong>
      )}
      <fieldset className={permissions ? "sd-list sd-permissions" : "sd-list"} aria-label={label}>
        {matches.slice(0, limit).map((i) => (
          <Check
            title={i.label}
            key={i.value}
            checked={value.includes(i.value)}
            change={(next) => change(next ? [...value, i.value] : value.filter((id) => id !== i.value))}
          />
        ))}
        {!matches.length && <small role="status">{l(match ? "noOptions" : "empty")}</small>}
        {matches.length > limit && <More loading={false} load={() => setLimit((v) => v + 100)} />}
      </fieldset>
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
  wide = false,
  description,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  actions?: ReactNode;
  small?: boolean;
  wide?: boolean;
  description?: string;
}) {
  const { l } = useLabels();
  return (
    <Dialog
      open
      title={title}
      size={small ? "sm" : wide ? "lg" : "md"}
      description={description}
      closeLabel={l("dismiss")}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogBody>
        <div className="sd-stack sd-modal">{children}</div>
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
  if (!pairs.length) return null;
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

/** Match the literal search term, never a pattern supplied by the operator. */
export function Highlight({ text, term }: { text: string; term?: string }) {
  const needle = term?.trim().toLowerCase();
  if (!needle) return text;
  const value = text.toLowerCase();
  let at = 0;
  const output: ReactNode[] = [];
  for (let hit = value.indexOf(needle); hit >= 0 && output.length < 200; hit = value.indexOf(needle, at)) {
    output.push(text.slice(at, hit), <mark key={hit}>{text.slice(hit, hit + needle.length)}</mark>);
    at = hit + needle.length;
  }
  return output.length ? (
    <>
      {output}
      {text.slice(at)}
    </>
  ) : (
    text
  );
}
