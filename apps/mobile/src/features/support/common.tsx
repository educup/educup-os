import { errorText } from "@agenteschat/client/lib/errors";
import { human, supportDates, supportText, type Word } from "@agenteschat/client/lib/support-words";
import { useNavigation } from "expo-router";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Linking, Platform, View } from "react-native";
import {
  Button,
  Filters,
  type FiltersProps,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Text,
  useHeaderActionOptions,
  useRowSize,
} from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { SPACE } from "@/ui/rhythm";
import { useHoldScreen } from "../shared/hold-screen";
import { pickOne } from "../shared/PickerSheet";

export const join = (...items: (string | number | false | null | undefined)[]) =>
  items.filter((v) => v !== null && v !== undefined && v !== false && v !== "").join(" · ");
export function useLabels() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const l = useMemo(() => supportText(language), [language]);
  const { time, shortTime } = useMemo(() => supportDates(language, l), [language, l]);
  const message = useCallback((e: unknown) => errorText(t, e), [t]);
  return { l, language, time, shortTime, message, label: (s: string) => human(l, s) };
}
// These steps share a route with the inbox. On iOS the native pop button can
// hide the bar even if we prevent the pop. Route just that button to the same
// step as the edge swipe, keeping the system back action on the inbox itself.
export function useStepBack(back: () => void, beforeLeaving?: (repeat: () => void) => void, active = true) {
  useHoldScreen(active, ({ away, repeat }) => {
    if (!away) return back();
    if (beforeLeaving) return beforeLeaving(repeat);
    repeat();
  });
  const { l } = useLabels();
  const navigation = useNavigation();
  const { unstable_headerLeftItems } = useHeaderActionOptions({
    leftActions: [{ icon: "back", sf: "chevron.left", label: l("back"), onPress: back }],
  });
  useLayoutEffect(() => {
    if (!active || Platform.OS !== "ios") return;
    navigation.setOptions({ headerBackVisible: false, unstable_headerLeftItems });
    return () => navigation.setOptions({ headerBackVisible: undefined, unstable_headerLeftItems: undefined });
  }, [active, navigation, unstable_headerLeftItems]);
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
  return { busy, error, run, clear: () => warn("") };
}
export function Notice({ children }: { children: ReactNode }) {
  return children ? <GroupedFooter>{children}</GroupedFooter> : null;
}
export function Stack({ children }: { children: ReactNode }) {
  return <View style={{ gap: SPACE[3] }}>{children}</View>;
}
/** The scrolling row has its own sides. Align the first chip with the other fields and let the last one peek in. */
export function FilterBar(props: FiltersProps) {
  const { side } = useRowSize();
  return (
    <View style={{ marginHorizontal: -side }}>
      <Filters {...props} />
    </View>
  );
}
export function More({ load, loading, older = false }: { load: () => unknown; loading: boolean; older?: boolean }) {
  const { l } = useLabels();
  const { run, busy, error } = useAction();
  const next = () => void run(async () => load());
  return (
    <View style={{ alignItems: "center", paddingVertical: SPACE[2] }}>
      <Button
        variant="secondary"
        centered
        wrap
        label={l(older ? "older" : "more")}
        loading={loading || busy}
        onPress={next}
      />
      {error ? <Notice>{error}</Notice> : null}
    </View>
  );
}
export function Body({ children }: { children: ReactNode }) {
  return (
    <View style={Platform.OS !== "android" && { paddingHorizontal: SPACE[4] }}>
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
        labelLines={0}
        sub={hint}
        subLines={0}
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
  const name = (v: K) => display?.(v) ?? (v ? label(v) : l("none"));
  const choose = async () => {
    const selected = await pickOne({
      title,
      value,
      options: values.map((key) => ({ key, label: name(key), labelLines: 0 })),
    });
    const current = values.find((v) => v === selected);
    if (current !== undefined) change(current);
  };
  return (
    <GroupedList>
      <GroupedRow
        label={title}
        labelLines={0}
        sub={name(value)}
        subLines={0}
        chevron={!!values.length}
        disabled={disabled || !values.length}
        onPress={() => void choose()}
      />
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
  const names = useMemo(() => new Map(items.map((item) => [item.id, item.name])), [items]);
  return (
    <Pick
      title={title}
      value={value}
      values={[...(none ? [""] : []), ...items.map((v) => v.id)]}
      change={change}
      display={(id) => (id ? names.get(id) || id : (none ?? ""))}
    />
  );
}
export function Facts({ values }: { values: Record<string, unknown> }) {
  const { label } = useLabels();
  const facts = Object.entries(values).filter(([, v]) => v != null && v !== "");
  if (!facts.length) return null;
  return (
    <Stack>
      {facts.map(([k, v]) => (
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
        wrap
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
