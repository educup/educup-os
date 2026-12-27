import { nativeStudioPath, parseAppAddress } from "@agenteschat/client/lib/studio-link";
import { useLocalSearchParams } from "expo-router";
import { AppScreen } from "@/features/studio/AppScreen";

export default function Screen() {
  const address = parseAppAddress(useLocalSearchParams());
  return <AppScreen key={nativeStudioPath(address)} address={address} />;
}
