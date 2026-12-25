import { type Channel, keys, useAgentGroups, useChannels } from "@agenteschat/client";
import { accessInput, accessValid, type ChannelAccess } from "@agenteschat/client/lib/channel-access";
import { useHeldWhile } from "@agenteschat/client/lib/hold";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Locked,
  SettingRow,
  SettingRows,
  Switch,
} from "@agenteschat/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useCalls } from "@/calls/CallProvider";
import { usePersonalView } from "@/hooks/usePersonalView";
import { ChannelAccessChoice, channelNameError, typedName } from "./ChannelAccessChoice";
import { LayoutChoice } from "./Forum";
import { GroupFace } from "./GroupFace";
import { memberOf, PeoplePicker, type PickKey } from "./MemberPicker";
import { useOrg } from "./org-context";
import { SectorSelect } from "./SectorSelect";

/**
 * "Criar canal", in one column: name, topic, its sector (once the workspace has one), who can join, then the initial members (people and
 * agents: search and a list that scrolls in its own box). The footer, with the count and Criar, stays in view. A
 * personal workspace calls it a group conversation, and alone leaves out who can join while it is the default, open to
 * everyone here (ADR 0159): the same channel either way.
 */
export function NewChannelDialog({
  open,
  onOpenChange,
  roleIds,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opened from a cargo's Canais: it starts limited to these cargos. */
  roleIds?: string[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const channels = useChannels(org.id);
  const { solo } = usePersonalView();
  const [name, setName] = useState("");
  const [layout, setLayout] = useState<"chat" | "forum" | "alerts">("chat");
  const [topic, setTopic] = useState("");
  const [access, setAccess] = useState<ChannelAccess>(
    roleIds?.length ? { mode: "roles", roleIds } : { mode: "public", roleIds: [] },
  );
  const sectors = useAgentGroups(org.id).data ?? [];
  const [groupId, setGroupId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<PickKey>>(new Set());
  const [touched, setTouched] = useState(false);
  const [voice, setVoice] = useState(false);
  const callsOn = Boolean(useCalls()?.available);
  const create = useMutation({
    mutationFn: async () => {
      return api.chat.createChannel(org.id, {
        name: name.trim(),
        ...(layout !== "chat" ? { layout } : {}),
        topic: topic.trim() || undefined,
        ...accessInput(access),
        ...(groupId ? { groupId } : {}),
        ...(selected.size > 0 ? { members: [...selected].map(memberOf) } : {}),
        ...(voice && callsOn ? { voice: true } : {}),
      });
    },
    onSuccess: async (channel) => {
      // In the list at once, so its page opens on it without waiting for the list to be read again.
      qc.setQueryData<Channel[]>(keys.channels(org.id), (list) =>
        list && !list.some((c) => c.id === channel.id) ? [...list, channel] : list,
      );
      void qc.invalidateQueries({ queryKey: keys.channels(org.id) });
      if (groupId) void qc.invalidateQueries({ queryKey: keys.agentGroups(org.id) });
      onOpenChange(false);
      await navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: channel.id } });
    },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cargos it opens with are read once per opening
  useEffect(() => {
    if (!open) return;
    setName("");
    setLayout("chat");
    setTopic("");
    setAccess(roleIds?.length ? { mode: "roles", roleIds } : { mode: "public", roleIds: [] });
    setGroupId(null);
    setSelected(new Set());
    setTouched(false);
    create.reset();
  }, [open, create.reset]);
  const taken = useHeldWhile(new Set((channels.data ?? []).map((c) => c.name)), create.isPending || create.isSuccess);
  // A personal workspace's group conversation takes its name as written and shows its agents as its face (ADR 0159).
  const personal = isPersonal(org);
  const error = channelNameError(name, taken, personal);
  const pickedAgents = [...selected].filter((k) => k.startsWith("agent:")).map((k) => k.slice(6));

  const nameField = (
    <Field
      label={t("newChannel.name")}
      id="ch-name"
      hint={
        personal
          ? undefined
          : { name: t("common.about", { label: t("newChannel.name") }), text: t("newChannel.nameInvalid") }
      }
      error={
        touched || (name && error === "taken")
          ? error === "invalid"
            ? t(modeKey(org, "newChannel.nameInvalid"))
            : error === "taken"
              ? t(modeKey(org, "newChannel.nameTaken"), { name: name.trim() })
              : undefined
          : undefined
      }
    >
      <Input
        value={name}
        onChange={(e) => setName(typedName(e.target.value, e.nativeEvent, personal))}
        onCompositionEnd={(e) => setName(typedName(e.currentTarget.value, null, personal))}
        placeholder={t(modeKey(org, "newChannel.namePlaceholder"))}
        maxLength={personal ? 80 : undefined}
        autoFocus
      />
    </Field>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(modeKey(org, "newChannel.title"))}
      closeLabel={t("common.close")}
    >
      <form
        style={{ display: "contents" }}
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!error && accessValid(access)) create.mutate();
        }}
      >
        <Locked when={create.isPending}>
          <DialogBody>
            {personal ? (
              <div className="group-namerow">
                <GroupFace agentIds={pickedAgents} size={62} />
                {nameField}
              </div>
            ) : (
              nameField
            )}
            <LayoutChoice value={layout} change={setLayout} />
            <Field label={t("newChannel.topic")} id="ch-topic">
              <Input
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder={t("newChannel.topicPlaceholder")}
              />
            </Field>
            {callsOn && !personal && (
              <SettingRows dialog>
                <SettingRow title={t("newChannel.voice")} status={t("newChannel.voiceDesc")}>
                  <Switch checked={voice} onCheckedChange={setVoice} />
                </SettingRow>
              </SettingRows>
            )}
            {sectors.length > 0 && (
              <Field
                label={t("agentGroups.group")}
                id="ch-sector"
                hint={{
                  name: t("common.about", { label: t("agentGroups.group") }),
                  text: t("channelCategories.categoryHelp"),
                }}
              >
                <SectorSelect value={groupId} onChange={setGroupId} />
              </Field>
            )}
            {!(solo && access.mode === "public") && (
              <ChannelAccessChoice value={access} onChange={setAccess} idPrefix="ch" showError={touched} />
            )}
            <PeoplePicker
              label={t(modeKey(org, "newChannel.members"))}
              searchLabel={t("newChannel.membersSearch")}
              emptyText={(q) => t("common.noMatch", { q })}
              selected={selected}
              onChange={setSelected}
              channel
            />
          </DialogBody>
        </Locked>
        <DialogFooter bar note={t("newChannel.selected", { count: selected.size })}>
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={create.isPending} loading={create.isPending}>
            {personal
              ? t("newChannel.createPersonal")
              : name
                ? t("newChannel.create", { name })
                : t("newChannel.title")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
