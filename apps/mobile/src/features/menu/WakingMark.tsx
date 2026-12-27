import type { OrgSummary } from "@agenteschat/client";
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "@/ui";
import { WorkspaceMark } from "../me/WorkspacesPages";

const SWELL = 1.09;
const SWELL_MS = 120;
const SETTLE_MS = 160;

/** Pulse the workspace's own mark once when the pull reaches the menu threshold. */
export function WakingMark({
  org,
  size,
  awake,
}: {
  org: Pick<OrgSummary, "mode" | "role" | "logo" | "accent">;
  size: number;
  awake: SharedValue<boolean>;
}) {
  const { reducedMotion } = useTheme();
  const swell = useSharedValue(1);
  useAnimatedReaction(
    () => awake.get(),
    (now, before) => {
      if (reducedMotion || !now || before !== false) return;
      swell.set(withSequence(withTiming(SWELL, { duration: SWELL_MS }), withTiming(1, { duration: SETTLE_MS })));
    },
    [reducedMotion],
  );
  const stands = useAnimatedStyle(() => ({ transform: [{ scale: swell.get() }] }));
  return (
    <Animated.View style={stands}>
      <WorkspaceMark org={org} size={size} />
    </Animated.View>
  );
}
