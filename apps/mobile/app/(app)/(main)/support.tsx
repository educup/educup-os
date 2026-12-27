import { useLocalSearchParams } from "expo-router";
import { SupportScreen } from "@/features/support/SupportScreen";

export default function Screen() {
  const { account, case: externalId } = useLocalSearchParams<{ account?: string; case?: string }>();
  return (
    <SupportScreen
      key={JSON.stringify([account, externalId])}
      account={typeof account === "string" ? account : undefined}
      externalId={typeof externalId === "string" ? externalId : undefined}
    />
  );
}
