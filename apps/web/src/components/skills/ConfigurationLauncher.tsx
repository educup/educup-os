import { Button } from "@agenteschat/ui";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingList } from "@/components/Loading";

const ConfigurationDialog = lazy(() => import("./ConfigurationDialog"));

export function ConfigurationLauncher({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" icon="settings" onClick={() => setOpen(true)}>
        {t("configurationSources")}
      </Button>
      {open && (
        <Suspense fallback={<LoadingList count={1} avatar={false} />}>
          <ConfigurationDialog agentId={agentId} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </>
  );
}
