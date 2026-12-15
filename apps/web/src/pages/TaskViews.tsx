import { Segmented } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

export function TaskViews({ value }: { value: "mine" | "team" | "missions" }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  return (
    <Segmented
      label={t("issues.title")}
      value={value}
      options={(["mine", "team", "missions"] as const).map((v) => ({ value: v, label: t(`issues.views.${v}`) }))}
      onValueChange={(next) => {
        const params = { orgId: org.id };
        if (next === "missions") void navigate({ to: "/org/$orgId/threads", params, search: { tab: "missions" } });
        else
          void navigate({
            to: "/org/$orgId/issues",
            params,
            search: (prev) => ({
              ...prev,
              open: undefined,
              m: undefined,
              tab: undefined,
              scope: next === "mine" ? ("mine" as const) : undefined,
            }),
          });
      }}
    />
  );
}
