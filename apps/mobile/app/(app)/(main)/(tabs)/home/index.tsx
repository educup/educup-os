import { TabRoot } from "@/features/launch/tab-root";
import { useBarTab } from "@/features/tabs/use-bar";
import { HomeScreen } from "@/features/workspace/Screens";

export default function HomeTab() {
  useBarTab("home");
  return (
    <TabRoot>
      <HomeScreen />
    </TabRoot>
  );
}
