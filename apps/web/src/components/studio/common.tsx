import { errorText } from "@agenteschat/client/lib/errors";
import {
  type Address,
  appLink,
  type Catalog,
  type Client,
  type Draft,
  type Panel,
  type RecordApp,
  serial,
} from "@agenteschat/client/lib/studio-data";
import { human, studioText, type Word } from "@agenteschat/client/lib/studio-words";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  Select,
  Textarea,
} from "@agenteschat/ui";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { publicOrigin } from "@/lib/public-origin";

export type LocationProps = { search: Address; go: (to: Address, replace?: boolean) => void };
export type Home = LocationProps & { c: Client; catalog: Catalog };
export type PageProps = Home & {
  app: RecordApp;
  draft?: Draft;
  drafts: Draft[];
  select: (panel: Panel, options?: Pick<Address, "draft" | "path">) => void;
};
export function useLabels() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const l = useMemo(() => studioText(locale), [locale]);
  return {
    l,
    locale,
    word: (key: string) => human(l, key),
    error: (e: unknown) => errorText(t, e),
    date: (d?: string | null) =>
      d ? new Date(d).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) : "—",
    money: (cents?: number) =>
      cents === undefined
        ? "—"
        : new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(cents / 100),
  };
}
export function Bar({ children, end }: { children: ReactNode; end?: boolean }) {
  return <div className={end ? "wsapp-bar wsapp-end" : "wsapp-bar"}>{children}</div>;
}
export function Stack({ children }: { children: ReactNode }) {
  return <div className="wsapp-stack">{children}</div>;
}
export function Card({ children, title, action }: { children: ReactNode; title?: string; action?: ReactNode }) {
  return (
    <section className="wsapp-card">
      {(title || action) && (
        <div className="wsapp-between">
          <h3>{title}</h3>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
export function Status({ value }: { value: string }) {
  const { word } = useLabels();
  return (
    <span className="wsapp-state" data-state={value}>
      {word(value)}
    </span>
  );
}
export function Mark({ app }: { app: Pick<RecordApp, "name" | "kind" | "template"> }) {
  const id = [...app.name].reduce((a, n) => a + (n.codePointAt(0) ?? 0), 0);
  return (
    <span className="wsapp-mark" data-color={id % 5} aria-hidden="true">
      {app.kind === "link" ? <Icon name="link" /> : app.name.slice(0, 1).toLocaleUpperCase()}
    </span>
  );
}
export function Busy() {
  const { l } = useLabels();
  return (
    <div className="wsapp-notice" role="status" aria-busy="true">
      {l("loading")}
    </div>
  );
}
export function Alert({ value, retry }: { value: unknown; retry?: () => void }) {
  const { l, error } = useLabels();
  return value ? (
    <div className="wsapp-warn" role="alert">
      {typeof value === "string" ? value : error(value)}
      {retry && (
        <Button size="sm" variant="ghost" onClick={retry}>
          {l("retry")}
        </Button>
      )}
    </div>
  ) : null;
}
export function State({ query }: { query: { isError: boolean; error: unknown; refetch: () => unknown } }) {
  return query.isError ? <Alert value={query.error} retry={() => void query.refetch()} /> : <Busy />;
}
export function Nothing({ title, hint, children }: { title?: string; hint?: string; children?: ReactNode }) {
  const { l } = useLabels();
  return (
    <div className="wsapp-empty">
      <Icon name="apps" />
      <strong>{title ?? l("empty")}</strong>
      {hint && <p>{hint}</p>}
      {children}
    </div>
  );
}
export function Line({
  label,
  value,
  change,
  lines = 0,
  limit = 1000,
  type = "text",
  disabled = false,
  placeholder,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
  lines?: number;
  limit?: number;
  type?: "text" | "password" | "search" | "url" | "number" | "date";
  disabled?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <Field label={label} id={id}>
      {lines ? (
        <Textarea
          id={id}
          value={value}
          rows={lines}
          disabled={disabled}
          maxLength={limit}
          placeholder={placeholder}
          onChange={(e) => change(e.target.value)}
        />
      ) : (
        <Input
          id={id}
          type={type}
          maxLength={limit}
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          autoComplete={type === "password" ? "new-password" : "off"}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </Field>
  );
}
export type Option<T extends string = string> = { label: string; value: T };
export function Pick<T extends string>({
  label,
  value,
  change,
  items,
  disabled = false,
}: {
  label: string;
  value: T;
  change: (v: T) => void;
  items: readonly (T | Option<T>)[];
  disabled?: boolean;
}) {
  const { word } = useLabels();
  const options = items.map((i) => (typeof i === "string" ? { value: i, label: word(i) } : i));
  return (
    <Field label={label}>
      <Select
        placeholder={label}
        value={value || "~none"}
        disabled={disabled}
        onValueChange={(key) => {
          const active = options.find((i) => (i.value || "~none") === key);
          if (active) change(active.value);
        }}
        options={options.map((i) => ({ label: i.label, value: i.value || "~none" }))}
      />
    </Field>
  );
}
export function Toggle({
  label,
  value,
  change,
  disabled,
  hint,
}: {
  label: string;
  value: boolean;
  change: (v: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="wsapp-toggle">
      <Checkbox id={id} checked={value} onCheckedChange={change} disabled={disabled} />
      <label htmlFor={id}>
        {label}
        {hint && <small>{hint}</small>}
      </label>
    </div>
  );
}
export function Multi<T extends string>({
  items,
  selected,
  change,
}: {
  items: readonly (Option<T> | T)[];
  selected: T[];
  change: (items: T[]) => void;
}) {
  const { word } = useLabels();
  return (
    <div className="wsapp-options">
      {items.map((i) => {
        const { value, label } = typeof i === "string" ? { value: i, label: word(i) } : i;
        return (
          <Toggle
            key={value}
            label={label}
            value={selected.includes(value)}
            change={(v) => change(v ? [...selected, value] : selected.filter((x) => x !== value))}
          />
        );
      })}
    </div>
  );
}
export function Modal({
  title,
  children,
  close,
  actions,
  small = false,
  busy = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  actions?: ReactNode;
  small?: boolean;
  busy?: boolean;
}) {
  const { l } = useLabels();
  return (
    <Dialog
      open
      title={title}
      size={small ? "sm" : "lg"}
      closeLabel={l("dismiss")}
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogBody>
        <div className="wsapp-flow">
          <Stack>{children}</Stack>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>
          {l(actions ? "cancel" : "dismiss")}
        </Button>
        {actions}
      </DialogFooter>
    </Dialog>
  );
}
export function ValueList({ items }: { items: ([string, ReactNode] | false | undefined | null)[] }) {
  return (
    <dl className="wsapp-dl">
      {items.map(
        (row) =>
          row && (
            <div key={row[0]}>
              <dt>{row[0]}</dt>
              <dd>{row[1] ?? "—"}</dd>
            </div>
          ),
      )}
    </dl>
  );
}
export function Raw({ value }: { value: unknown }) {
  return <pre className="wsapp-raw">{typeof value === "string" ? value : serial(value)}</pre>;
}
export function Sha({ value }: { value?: string | null }) {
  return <code title={value ?? ""}>{value?.slice(0, 10) ?? "—"}</code>;
}
export function Copy({ text, label, hint }: { text: string; label?: string; hint?: string }) {
  const { l } = useLabels();
  const [feedback, show] = useState<Word>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Button
      size="sm"
      variant="ghost"
      title={hint}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          show("copied");
        } catch {
          show("failed");
        }
        clearTimeout(timer.current);
        timer.current = setTimeout(() => show(undefined), 1800);
      }}
    >
      {feedback ? l(feedback) : (label ?? l("copy"))}
    </Button>
  );
}
export function ShareLink({ orgId, to }: { orgId: string; to: Address }) {
  const { l } = useLabels();
  return <Copy label={l("copyLink")} hint={l("sharedLink")} text={appLink(publicOrigin(), orgId, to)} />;
}
export function Pages({
  offset,
  next,
  step = 50,
  set,
}: {
  offset: number;
  next?: number | null;
  step?: number;
  set: (value: number) => void;
}) {
  const { l } = useLabels();
  if (!offset && !next) return null;
  return (
    <Bar end>
      <Button size="sm" variant="ghost" disabled={!offset} onClick={() => set(Math.max(0, offset - step))}>
        {l("previous")}
      </Button>
      <small>{1 + Math.floor(offset / step)}</small>
      <Button size="sm" variant="ghost" disabled={!next} onClick={() => next && set(next)}>
        {l("next")}
      </Button>
    </Bar>
  );
}
export function download(name: string, content: string | Uint8Array<ArrayBuffer>, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function external(href: string) {
  const url = new URL(href);
  if (url.protocol !== "https:" || url.username || url.password) throw Error("url");
  const a = document.createElement("a");
  a.href = url.href;
  a.target = "_blank";
  a.rel = "noreferrer noopener";
  a.click();
}
