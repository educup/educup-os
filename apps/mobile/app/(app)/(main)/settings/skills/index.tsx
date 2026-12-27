import { useLocalSearchParams } from "expo-router";
import { SkillsScreen } from "@/features/settings/SkillsScreen";

/** Configurações › Skills: the workspace's library (admins). */
export default function SettingsSkillsRoute() {
  const { configurationAgent } = useLocalSearchParams<{ configurationAgent?: string }>();
  return <SkillsScreen configurationAgent={configurationAgent} />;
}
