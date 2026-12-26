import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { TabStack } from "@/ui/navigation";

/**
 * Android: no bar over the root from its first frame. Its search bar stands in the bar's place (`BarSearch` hides the
 * bar once it is drawn; a pane draws a bar of its own), so the bar with the tab's title ("Search") no longer shows for
 * a moment first.
 */
const ROOT = Platform.OS === "android" ? { headerShown: false } : undefined;

/** Search, pushed from the workspace: a stack whose root has the large title. */
export default function SearchStack() {
  const { t } = useTranslation();
  return <TabStack title={t("mobile.find.title")} {...(ROOT ? { root: ROOT } : {})} />;
}
