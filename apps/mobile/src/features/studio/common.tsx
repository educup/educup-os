import { errorText } from "@agenteschat/client/lib/errors";
import {
  type Address,
  appLink,
  type Catalog,
  type Client,
  type Draft,
  nativeStudioPath,
  type Panel,
  type RecordApp,
  serial,
} from "@agenteschat/client/lib/studio-data";
import { human, studioText } from "@agenteschat/client/lib/studio-words";
import type { Href } from "expo-router";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Share, View } from "react-native";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Sheet, SheetContent, Text } from "@/ui";
import { LabeledInput } from "@/ui/LabeledInput";
import { router } from "@/ui/navigation";
import { openOwnPage } from "../links/own-page";

export type Base = { c: Client; address: Address; origin: string };
export type AppPage = Base & {
  app: RecordApp;
  catalog: Catalog;
  draft?: Draft;
  drafts: Draft[];
  select: (view: Panel, options?: Pick<Address, "draft" | "path">) => void;
};
export function navigate(address: Address, replace = false) {
  const path = nativeStudioPath(address) as Href;
  if (replace) router.replace(path);
  else router.push(path);
}
export function useLabels() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const l = useMemo(() => studioText(language), [language]);
  const time = (v?: string | null) => (v ? new Date(v).toLocaleString(language) : "—");
  return {
    l,
    language,
    time,
    word: (v: string) => human(l, v),
    error: (e: unknown) => errorText(t, e),
    money: (v?: number) =>
      v === undefined ? "—" : new Intl.NumberFormat(language, { style: "currency", currency: "USD" }).format(v / 100),
  };
}
export const short = (s?: string | null) => s?.slice(0, 10) ?? "—";
export const join = (...values: (string | number | false | null | undefined)[]) =>
  values.filter((v) => v !== false && v != null && v !== "").join(" · ");
export function Stack({ children }: { children: ReactNode }) {
  return <View style={{ gap: 12 }}>{children}</View>;
}
export function Heading({ children }: { children: string }) {
  return <GroupedHeader>{children}</GroupedHeader>;
}
export function Hint({ children }: { children: ReactNode }) {
  return children ? <GroupedFooter>{children}</GroupedFooter> : null;
}
export function Body({ children }: { children: ReactNode }) {
  return (
    <View style={{ paddingHorizontal: 16 }}>
      <Text selectable>{children}</Text>
    </View>
  );
}
export function Raw({ value }: { value: unknown }) {
  return <Body>{typeof value === "string" ? value : serial(value)}</Body>;
}
export function Notice({ reason }: { reason: unknown }) {
  const { error } = useLabels();
  return reason ? <Hint>{error(reason)}</Hint> : null;
}
export function State({ query }: { query: { isError: boolean; error: unknown; refetch: () => unknown } }) {
  const { l } = useLabels();
  return query.isError ? (
    <Stack>
      <Notice reason={query.error} />
      <Button variant="secondary" label={l("retry")} onPress={() => void query.refetch()} />
    </Stack>
  ) : (
    <Hint>{l("loading")}</Hint>
  );
}
export function Form({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { l } = useLabels();
  return (
    <Sheet open onClose={close}>
      <SheetContent>
        <Stack>
          <Heading>{title}</Heading>
          {children}
          <Button variant="text" label={l("cancel")} onPress={close} />
        </Stack>
      </SheetContent>
    </Sheet>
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
  change: (s: string) => void;
  multi?: boolean;
  limit?: number;
}) {
  return <LabeledInput label={title} value={value} onChangeText={change} multiline={multi} maxLength={limit} />;
}
export function Choice<T extends string>({
  title,
  items,
  value,
  change,
  display,
}: {
  title: string;
  items: readonly T[];
  value: T;
  change: (v: T) => void;
  display?: (v: T) => string;
}) {
  const { word, l } = useLabels();
  const [open, set] = useState(false);
  const name = (i: T) => display?.(i) ?? word(i);
  return (
    <GroupedList>
      <GroupedRow label={title} sub={name(value) || l("choose")} chevron onPress={() => set(!open)} />
      {open &&
        items.map((i) => (
          <GroupedRow
            key={i}
            label={name(i)}
            labelLines={4}
            value={i === value ? l("yes") : undefined}
            onPress={() => {
              set(false);
              change(i);
            }}
          />
        ))}
    </GroupedList>
  );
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
  set: (n: number) => void;
}) {
  const { l } = useLabels();
  return offset || next ? (
    <Stack>
      {!!offset && <Button variant="text" label={l("previous")} onPress={() => set(Math.max(0, offset - step))} />}
      {!!next && <Button variant="secondary" label={l("next")} onPress={() => set(next)} />}
    </Stack>
  ) : null;
}
export function Browser({ target, base, label }: { target: Address; base: Base; label?: string }) {
  const { l } = useLabels();
  return (
    <Button
      variant="secondary"
      label={label ?? l("standalone")}
      onPress={() => openOwnPage(appLink(base.origin, base.c.orgId, target))}
    />
  );
}
export function ShareLink({ target, base }: { target: Address; base: Base }) {
  const { l } = useLabels();
  const [failure, set] = useState<unknown>();
  const send = async () => {
    const url = appLink(base.origin, base.c.orgId, target);
    try {
      await Share.share({ message: url });
    } catch (e) {
      set(e);
    }
  };
  return (
    <Stack>
      <Button variant="text" label={l("share")} onPress={() => void send()} />
      <Notice reason={failure} />
    </Stack>
  );
}
