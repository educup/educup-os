import { type ProjectSync, SYNC_SHAPES } from "@agenteschat/client/lib/project-sync";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { GroupedList, GroupedRow, IconButton } from "@/ui";
import { SocialMark } from "@/ui/auth/SocialMarks";
import { useColors } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";

/** The state's disc over the mark, and how far past its corner it stands. */
const DISC = 14;
const PAST = -4;

/**
 * How the project on screen stands with GitHub, beside its chip (the web's `ProjectGitHub`): GitHub's mark with the
 * state in its corner, by shape and color, said in full by its name. A press opens a sheet with it, the repositories
 * and, for who may change them, the settings.
 */
export function ProjectGitHub({ sync, onSettings }: { sync: ProjectSync; onSettings?: () => void }) {
  const { t } = useTranslation();
  const c = useColors();
  const sheet = useSheet();
  const { state, repositories } = sync;
  const says = sync.says.map((word) => t(word)).join(" · ");
  const disc = { working: c.ok, paused: c.warn, attention: c.danger, off: c.muted, loading: c.muted }[state];
  const show = () =>
    sheet.open(
      <>
        <SheetTitle title="GitHub" subtitle={says} />
        {repositories.length > 0 || onSettings ? (
          <GroupedList>
            {repositories.map((repository) => (
              <GroupedRow key={repository} label={repository} labelLines={0} />
            ))}
            {onSettings ? (
              <GroupedRow label={t("githubApp.setup.settings")} onPress={() => sheet.close(onSettings)} />
            ) : null}
          </GroupedList>
        ) : null}
      </>,
    );
  return (
    <IconButton
      small
      icon="link"
      label={["GitHub", says, ...repositories].join(" · ")}
      onPress={show}
      mark={
        <View>
          <SocialMark provider="github" color={state === "off" ? c.faint : c.ink} size={20} />
          {state === "loading" ? null : (
            <Svg width={DISC} height={DISC} viewBox="0 0 12 12" style={styles.state}>
              <Circle cx={6} cy={6} r={5} fill={disc} />
              <Path d={SYNC_SHAPES[state]} fill="none" stroke={c.raised} strokeWidth={1.6} strokeLinecap="round" />
            </Svg>
          )}
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  state: { position: "absolute", right: PAST, bottom: PAST },
});
