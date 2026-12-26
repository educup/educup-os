import { TabRoot } from "@/features/launch/tab-root";
import { useBarTab } from "@/features/tabs/use-bar";
import { MoreScreen } from "@/features/workspace/Screens";

export default function MoreTab() {
  useBarTab("more");
  return (
    <TabRoot>
      <MoreScreen />
    </TabRoot>
  );
}
