import { TextInput } from "react-native";
import { GroupedField, GroupedList } from "./Grouped";
import { useFieldText } from "./Text";
import { useTheme } from "./theme";
export function LabeledInput({
  label,
  value,
  onChangeText,
  multiline,
  maxLength,
  compact = false,
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  multiline: boolean;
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
          multiline={multiline}
          style={[
            font,
            { color: colors.ink, minHeight: multiline && !compact ? 96 : 44, ...(compact ? { maxHeight: 96 } : {}) },
          ]}
        />
      </GroupedField>
    </GroupedList>
  );
}
