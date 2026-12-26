import { useTranslation } from "react-i18next";
import { TabStack } from "@/ui/navigation";

export default function WorkspaceStack() {
  const { t } = useTranslation();
  return <TabStack title={t("mobile.workspace.more")} />;
}
