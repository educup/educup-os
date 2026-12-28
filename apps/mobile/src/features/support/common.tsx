import { errorText } from "@agenteschat/client/lib/errors";
import { human, supportText, type Word } from "@agenteschat/client/lib/support-words";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, View } from "react-native";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Text } from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";

export const join = (...items: (string | number | false | null | undefined)[]) =>
  items.filter((v) => v !== null && v !== undefined && v !== false && v !== "").join(" · ");
export function useLabels() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const l = useMemo(() => supportText(language), [language]);
  const time = (date?: string | number | null) =>
    date
      ? new Date(typeof date === "number" ? date * 1000 : date).toLocaleString(language, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : l("noTime");
  const shortTime = (date: string | number | null, now: number) => {
    if (!date) return l("noTime");
    const at = new Date(typeof date === "number" ? date * 1000 : date);
    const current = new Date(now);
    if (Number.isNaN(at.getTime())) return l("noTime");
    return at.toDateString() === current.toDateString()
      ? at.toLocaleTimeString(language, { hour: "numeric", minute: "2-digit" })
      : at.toLocaleDateString(language, {
          month: "short",
          day: "numeric",
          year: at.getFullYear() !== current.getFullYear() ? "numeric" : undefined,
        });
  };
  const message = useCallback((e: unknown) => errorText(t, e), [t]);
  return { l, language, time, shortTime, message, label: (s: string) => human(l, s) };
}
export function useAction() {
  const { message } = useLabels();
  const lock = useRef(false);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") warn(message(e));
    } finally {
      lock.current = false;
      wait(false);
    }
  };
  return { busy, error, run };
}
export function Notice({ children }: { children: ReactNode }) {
  return children ? <GroupedFooter>{children}</GroupedFooter> : null;
}
export function Stack({ children }: { children: ReactNode }) {
  return <View style={{ gap: 12 }}>{children}</View>;
}
export function Body({ children }: { children: ReactNode }) {
  return (
    <View style={{ paddingHorizontal: 16 }}>
      <Text selectable>{children}</Text>
    </View>
  );
}
export function Field({
  title,
  value,
  change,
  multi = false,
  limit = 500,
}: {
  title: string;
  value: string;
  change: (v: string) => void;
  multi?: boolean;
  limit?: number;
}) {
  return <LabeledInput label={title} value={value} onChangeText={change} multiline={multi} maxLength={limit} />;
}
export function Check({
  title,
  value,
  change,
  hint,
  disabled,
}: {
  title: string;
  value: boolean;
  change: (v: boolean) => void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <GroupedList>
      <GroupedRow
        label={title}
        labelLines={4}
        sub={hint}
        toggle={value}
        disabled={disabled}
        onPress={() => change(!value)}
      />
    </GroupedList>
  );
}
export function Pick<K extends string>({
  title,
  values,
  value,
  change,
  display,
  disabled,
}: {
  title: string;
  values: readonly K[];
  value: K;
  change: (v: K) => void;
  display?: (v: K) => string;
  disabled?: boolean;
}) {
  const { l, label } = useLabels();
  const [open, expand] = useState(false);
  const name = (v: K) => display?.(v) ?? (v ? label(v) : l("none"));
  return (
    <GroupedList>
      <GroupedRow label={title} sub={name(value)} chevron disabled={disabled} onPress={() => expand(!open)} />
      {open &&
        values.map((v) => (
          <GroupedRow
            key={v}
            label={name(v)}
            labelLines={3}
            value={value === v ? l("yes") : undefined}
            disabled={disabled}
            onPress={() => {
              expand(false);
              change(v);
            }}
          />
        ))}
    </GroupedList>
  );
}
export function Named({
  title,
  items,
  value,
  change,
  none,
}: {
  title: string;
  items: readonly { id: string; name?: string | null }[];
  value: string;
  change: (v: string) => void;
  none?: string;
}) {
  return (
    <Pick
      title={title}
      value={value}
      values={[...(none ? [""] : []), ...items.map((v) => v.id)]}
      change={change}
      display={(id) => (id ? items.find((v) => v.id === id)?.name || id : (none ?? ""))}
    />
  );
}
export function Facts({ values }: { values: Record<string, unknown> }) {
  const { label } = useLabels();
  return (
    <Stack>
      {Object.entries(values)
        .filter(([, v]) => v != null && v !== "")
        .map(([k, v]) => (
          <Body key={k}>{join(label(k), typeof v === "object" ? JSON.stringify(v) : String(v))}</Body>
        ))}
    </Stack>
  );
}
export function External({ url, name }: { url: string; name?: string }) {
  const { l } = useLabels();
  const { run, busy, error } = useAction();
  if (!/^https:\/\//i.test(url)) return null;
  return (
    <>
      <Button
        label={name || l("openExternal")}
        variant="secondary"
        disabled={busy}
        onPress={() => void run(() => Linking.openURL(url))}
      />
      <Notice>{error}</Notice>
    </>
  );
}
export function Heading({ word }: { word: Word }) {
  const { l } = useLabels();
  return <GroupedHeader>{l(word)}</GroupedHeader>;
}
