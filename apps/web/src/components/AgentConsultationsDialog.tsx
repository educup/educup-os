import type { ExternalAgent } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useAgentConsultations } from "@agenteschat/client/lib/use-agent-consultations";
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Input,
  List,
  Locked,
  Segmented,
  SettingNote,
} from "@agenteschat/ui";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { AgentAvatar } from "./AgentAvatar";
import { ErrorState, LoadingList } from "./Loading";
import { useOrg } from "./org-context";

export function AgentConsultationsDialog({ agent, onClose }: { agent: ExternalAgent["agent"]; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const prefix = useId();
  const editor = useAgentConsultations(org.id, me.user.id, agent.id);
  const { current, query, mutation, conflict, direction } = editor;
  const label = t(`externalAgents.consultations.${direction}`, { handle: agent.handle });
  const submit = () =>
    editor.save(() => {
      toast.show(t("externalAgents.consultations.saved"));
      onClose();
    });
  return (
    <Dialog
      open
      title={t("externalAgents.consultations.title", { name: agent.name })}
      closeLabel={t("common.close")}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogBody className="apps-token">
        {query.isError ? (
          <ErrorState error={query.error} onRetry={() => void editor.reload()} />
        ) : !query.data || !current ? (
          <LoadingList count={3} />
        ) : (
          <Locked when={mutation.isPending}>
            <div className="apps-token">
              <p className="small muted">{t("externalAgents.consultations.help")}</p>
              <Segmented
                block
                label={t("externalAgents.consultations.action")}
                value={direction}
                onValueChange={editor.select}
                options={[
                  { value: "canAsk", label: t("externalAgents.consultations.ask"), hint: current.canAsk.length },
                  {
                    value: "canBeAskedBy",
                    label: t("externalAgents.consultations.receive"),
                    hint: current.canBeAskedBy.length,
                  },
                ]}
              />
              <div className="stack-8">
                <h3 className="ac-card__title">{label}</h3>
                {query.data.peers.length > 6 && (
                  <Input
                    type="search"
                    aria-label={t("externalAgents.consultations.search")}
                    placeholder={t("externalAgents.consultations.search")}
                    value={editor.search}
                    onChange={(e) => editor.filter(e.target.value)}
                  />
                )}
                {editor.full && <SettingNote icon="info">{t("externalAgents.consultations.limit")}</SettingNote>}
                {editor.peers.length ? (
                  <List aria-label={label}>
                    {editor.peers.map((peer) => {
                      const id = `${prefix}-${peer.id}`;
                      const checked = current[direction].includes(peer.id);
                      return (
                        <label
                          key={peer.id}
                          htmlFor={id}
                          className="ac-list__row ac-mediarow ac-mediarow--row agent-contact"
                        >
                          <span className="ac-mediarow__face">
                            <AgentAvatar agentId={peer.id} size="sm" name={peer.name} />
                          </span>
                          <span className="ac-mediarow__head">
                            <span className="app-row__name">{peer.name}</span>
                            <span className="small muted">@{peer.handle}</span>
                          </span>
                          <span className="ac-mediarow__end">
                            <Checkbox
                              id={id}
                              checked={checked}
                              disabled={conflict || (!checked && editor.full)}
                              onCheckedChange={() => editor.toggle(peer.id)}
                            />
                          </span>
                        </label>
                      );
                    })}
                  </List>
                ) : (
                  <p className="small muted" role="status">
                    {editor.search
                      ? t("common.noMatch", { q: editor.search })
                      : t("externalAgents.consultations.empty")}
                  </p>
                )}
                {editor.more && <Button onClick={editor.loadMore}>{t("externalAgents.consultations.more")}</Button>}
              </div>
              {current.revision === null && (
                <SettingNote icon="info">{t("externalAgents.consultations.firstSave")}</SettingNote>
              )}
              {query.data.unavailable && (
                <SettingNote icon="info">{t("externalAgents.consultations.unavailable")}</SettingNote>
              )}
              {conflict ? (
                <Alert>{t("externalAgents.consultations.conflict")}</Alert>
              ) : (
                mutation.isError && <Alert>{errorText(t, mutation.error)}</Alert>
              )}
            </div>
          </Locked>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose} disabled={mutation.isPending}>
          {t("common.cancel")}
        </Button>
        {conflict ? (
          <Button variant="primary" loading={query.isFetching} onClick={() => void editor.reload()}>
            {t("externalAgents.consultations.reload")}
          </Button>
        ) : (
          <Button variant="primary" loading={mutation.isPending} disabled={!editor.canSave} onClick={submit}>
            {t("common.save")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
