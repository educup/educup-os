import { Button, Dialog, DialogBody } from "@agenteschat/ui";
import { Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingList } from "@/components/Loading";
import { lazyDialog } from "@/lib/lazy-dialog";

const ConfigurationDialog = lazyDialog(() => import("./ConfigurationDialog").then((m) => m.default));

export function ConfigurationLauncher({ agentId }: { agentId?: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button icon="settings" onClick={() => setOpen(true)}>
        {t("skills.configurationSources")}
      </Button>
      {open && (
        <Suspense
          fallback={
            <Dialog
              open
              onOpenChange={(next) => !next && close()}
              title={t("skills.configurationSources")}
              closeLabel={t("common.close")}
            >
              <DialogBody>
                <LoadingList count={3} avatar={false} />
              </DialogBody>
            </Dialog>
          }
        >
          <ConfigurationDialog agentId={agentId} onClose={close} />
        </Suspense>
      )}
    </>
  );
}
