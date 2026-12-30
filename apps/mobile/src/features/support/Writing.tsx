import type { Writer, Written } from "@agenteschat/client/lib/support-writing";
import { type Mark, textRuns } from "@agenteschat/ui/support-writing";
import { Button, GroupedList, GroupedRow, Sheet, SheetBar, Text } from "@/ui";
import { Heading, Notice, Stack, useLabels } from "./common";
export function StyledText({ text, marks }: { text: string; marks?: Mark[] }) {
  if (!marks?.length) return <Text selectable>{text}</Text>;
  return (
    <Text selectable>
      {textRuns(text, marks).map(({ value, at, style }) => (
        <Text
          key={at}
          style={
            style === "bold"
              ? { fontWeight: "700" }
              : style === "italic"
                ? { fontStyle: "italic" }
                : style === "link"
                  ? { textDecorationLine: "underline" }
                  : undefined
          }
        >
          {value}
        </Text>
      ))}
    </Text>
  );
}
export function Formatting({ w, value, disabled }: { w: Writer; value: Written; disabled?: boolean }) {
  const { l } = useLabels();
  const close = () => w.toggle(false);
  return (
    <>
      <Button
        size="sm"
        wrap
        expanded={w.open}
        variant="text"
        disabled={disabled}
        label={l("formatBar")}
        onPress={() => w.toggle(true)}
      />
      <Sheet
        open={w.open}
        onClose={close}
        detents={value.text ? [0.75, 1] : undefined}
        header={<SheetBar title={l("formatBar")} onClose={close} />}
      >
        <Stack>
          <Notice>{l(w.issue ?? (w.rich ? "formatHint" : "formatPlain"))}</Notice>
          <GroupedList>
            {w.controls.map(([k, name, symbol]) => (
              <GroupedRow
                key={k}
                label={l(name)}
                value={symbol}
                labelLines={0}
                disabled={disabled}
                onPress={() => w.apply(k)}
              />
            ))}
          </GroupedList>
          {value.text ? (
            <>
              <Heading word="preview" />
              <StyledText {...value} />
            </>
          ) : null}
        </Stack>
      </Sheet>
    </>
  );
}
