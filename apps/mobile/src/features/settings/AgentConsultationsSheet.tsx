import type { ExternalAgent } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useAgentConsultations } from "@agenteschat/client/lib/use-agent-consultations";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Locked,
  SearchField,
  Segmented,
  Sheet,
  SheetBar,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { LoadFailed } from "../shared/FirstUse";
import { useMeId, useOrgId } from "../shared/hooks";

type Agent = Pick<ExternalAgent["agent"], "id" | "handle" | "name">;

export function AgentConsultationsRow({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <GroupedList>
        <GroupedRow
          icon="agent"
          label={t("externalAgents.consultations.action")}
          onPress={() => setOpen(true)}
          chevron
        />
      </GroupedList>
      {open ? <AgentConsultationsSheet key={agent.id} agent={agent} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function AgentConsultationsSheet({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const editor = useAgentConsultations(useOrgId(), useMeId() ?? "", agent.id);
  const { current, query, mutation, conflict, direction } = editor;
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  const submit = () =>
    editor.save(() => {
      toast({ title: t("externalAgents.consultations.saved"), icon: "check" });
      close();
    });
  return (
    <Sheet
      open={open}
      onClose={close}
      onGone={onClose}
      detents={[0.9]}
      header={
        <SheetBar
          title={t("externalAgents.consultations.action")}
          onClose={close}
          trailing={
            <Button
              variant="text"
              label={t("common.save")}
              loading={mutation.isPending}
              disabled={!editor.canSave}
              onPress={submit}
            />
          }
        />
      }
    >
      {query.isError ? (
        <LoadFailed onRetry={() => void editor.reload()} />
      ) : !query.data || !current ? (
        <SkeletonList rows={3} />
      ) : (
        <>
          <Text tone="muted">{t("externalAgents.consultations.help")}</Text>
          <Locked when={mutation.isPending}>
            <Segmented
              wide
              items={[
                { key: "canAsk", label: t("externalAgents.consultations.ask"), count: current.canAsk.length },
                {
                  key: "canBeAskedBy",
                  label: t("externalAgents.consultations.receive"),
                  count: current.canBeAskedBy.length,
                },
              ]}
              value={direction}
              onChange={(key) => editor.select(key === "canAsk" ? "canAsk" : "canBeAskedBy")}
            />
            <GroupedHeader>{t(`externalAgents.consultations.${direction}`, { handle: agent.handle })}</GroupedHeader>
            {query.data.peers.length > 6 ? (
              <SearchField
                accessibilityLabel={t("externalAgents.consultations.search")}
                placeholder={t("externalAgents.consultations.search")}
                value={editor.search}
                onChangeText={editor.filter}
              />
            ) : null}
            {editor.full ? <GroupedFooter>{t("externalAgents.consultations.limit")}</GroupedFooter> : null}
            {editor.peers.length ? (
              <GroupedList>
                {editor.peers.map((peer) => {
                  const checked = current[direction].includes(peer.id);
                  return (
                    <GroupedRow
                      key={peer.id}
                      label={peer.name}
                      labelLines={0}
                      belowText={`@${peer.handle}`}
                      checked={checked}
                      many
                      disabled={conflict || (!checked && editor.full)}
                      onPress={() => editor.toggle(peer.id)}
                    />
                  );
                })}
              </GroupedList>
            ) : (
              <GroupedFooter>
                {editor.search ? t("common.noMatch", { q: editor.search }) : t("externalAgents.consultations.empty")}
              </GroupedFooter>
            )}
            {editor.more ? (
              <Button variant="text" wide label={t("externalAgents.consultations.more")} onPress={editor.loadMore} />
            ) : null}
            {current.revision === null ? (
              <GroupedFooter>{t("externalAgents.consultations.firstSave")}</GroupedFooter>
            ) : null}
            {query.data.unavailable ? (
              <GroupedFooter>{t("externalAgents.consultations.unavailable")}</GroupedFooter>
            ) : null}
          </Locked>
          {conflict ? (
            <>
              <Text tone="danger">{t("externalAgents.consultations.conflict")}</Text>
              <Button
                wide
                variant="primary"
                label={t("externalAgents.consultations.reload")}
                loading={query.isFetching}
                onPress={() => void editor.reload()}
              />
            </>
          ) : mutation.isError ? (
            <Text tone="danger">{errorText(t, mutation.error)}</Text>
          ) : null}
        </>
      )}
    </Sheet>
  );
}
