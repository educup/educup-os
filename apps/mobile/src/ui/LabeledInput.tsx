import { TextInput, type TextInputProps } from "react-native";
import { GroupedField, GroupedList } from "./Grouped";
import { useFieldText } from "./Text";
import { useTheme } from "./theme";
export function LabeledInput({
  label,
  value,
  onChangeText,
  onSelectRange,
  multiline,
  inputMode,
  maxLength,
  compact = false,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  onSelectRange?: (v: { start: number; end: number }) => void;
  multiline: boolean;
  inputMode?: TextInputProps["inputMode"];
  maxLength?: number;
  compact?: boolean;
}) {
  const { colors } = useTheme();
  const font = useFieldText("body");
  return (
    <GroupedList>
      <GroupedField label={label} stacked>
        <TextInput
          accessibilityLabel={label}
          autoComplete="off"
          autoCorrect={false}
          spellCheck={false}
          maxLength={maxLength}
          value={value}
          onChangeText={onChangeText}
          onSelectionChange={onSelectRange ? ({ nativeEvent }) => onSelectRange(nativeEvent.selection) : undefined}
          multiline={multiline}
          inputMode={inputMode}
          style={[
            font,
            { color: colors.ink, minHeight: multiline && !compact ? 96 : 44, ...(compact ? { maxHeight: 96 } : {}) },
          ]}
        />
      </GroupedField>
    </GroupedList>
  );
}
