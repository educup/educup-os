import type { Desk } from "@agenteschat/client/lib/support-desk";
import { panelTitle } from "@agenteschat/client/lib/support-presentation";
import {
  type Admin,
  draftSummary,
  permissionSections,
  usePolicyReview,
  useSettings,
  useSupportDirectory,
} from "@agenteschat/client/lib/support-setup";
import { type Account, dataFields, grants, type Region } from "@agenteschat/client/lib/support-types";
import { useState } from "react";
import { Button, GroupedList, GroupedRow } from "@/ui";
import {
  Body,
  Check,
  External,
  Facts,
  Field,
  Heading,
  join,
  Named,
  Notice,
  Pick,
  Stack,
  useAction,
  useLabels,
} from "./common";
import { ServiceSettings } from "./Service";

const editList = <T extends string>(values: T[], key: T) =>
  values.includes(key) ? values.filter((v) => v !== key) : [...values, key];

export function Administration({ desk, select }: { desk: Desk; select: (id: string) => void }) {
  const { account, list } = desk;
  const { l } = useLabels();
  const { busy, error, run } = useAction();
  const [region, choose] = useState<Region>(account?.region ?? "us");
  const [auth, link] = useState("");
  const [adding, toggle] = useState(!account);
  const connectionId = adding ? undefined : account?.connectionId;
  if (!list) return null;
  const grant = (purpose: "workspace" | "personal") =>
    void run(async () => {
      link("");
      const result = await desk.root.post<{ url: string }>("oauth", { purpose, connectionId, region });
      link(result.url);
    });
  const install = () =>
    void run(async () => {
      const result = await desk.root.post<{ connectionId: string }>("private", { region, connectionId });
      await desk.refresh();
      select(result.connectionId);
    });
  return (
    <Stack>
      <Heading word="accounts" />
      {list.manage && account ? (
        <Check
          title={l("addAccount")}
          value={adding}
          change={(v) => {
            toggle(v);
            link("");
            choose(account.region);
          }}
        />
      ) : null}
      {list.manage && (list.oauth || list.privateInstall) ? (
        <>
          <Pick
            title={l("region")}
            value={region}
            values={["us", "eu", "au"] as const}
            change={(v) => {
              choose(v);
              link("");
            }}
            disabled={!!connectionId}
            display={(v) => v.toUpperCase()}
          />
          {list.oauth ? (
            <Button
              wrap
              variant="secondary"
              disabled={busy}
              label={join(l(adding ? "connect" : "replace"), "OAuth")}
              onPress={() => grant("workspace")}
            />
          ) : null}
          {list.privateInstall ? (
            <Button wrap variant="secondary" disabled={busy} label={l("privateInstall")} onPress={install} />
          ) : null}
        </>
      ) : !list.oauth && list.manage ? (
        <Notice>{l("unconfigured")}</Notice>
      ) : null}
      {account?.policy && list.oauth && !adding ? (
        <>
          <Notice>{l("personalHint")}</Notice>
          <Button wrap label={l("personal")} disabled={busy} variant="secondary" onPress={() => grant("personal")} />
        </>
      ) : null}
      {auth ? (
        <>
          <External url={auth} name={l("authorize")} />
          <Button label={l("refresh")} variant="text" onPress={() => void desk.refresh()} />
        </>
      ) : null}
      <Notice>{error}</Notice>
      {account && !adding ? <Manage account={account} desk={desk} /> : null}
    </Stack>
  );
}
function Manage({ desk, account }: { desk: Desk; account: Account }) {
  const a = useSettings(desk, account);
  const { settings, setup, change, patch, preview, health } = a;
  const { l, message, time } = useLabels();
  const { run, error, busy } = useAction();
  const [erase, confirm] = useState(false);
  if (preview)
    return (
      <Stack>
        <Heading word="preview" />
        <Body>{join(preview.workspace, preview.policy.label)}</Body>
        <PolicyReview a={a} preview={preview} />
        <Button wide wrap label={l("apply")} loading={busy} variant="primary" onPress={() => void run(a.commit)} />
        <Button wrap label={l("cancel")} variant="text" onPress={a.clear} />
        <Notice>{error}</Notice>
      </Stack>
    );
  if (erase)
    return (
      <Stack>
        <Notice>{l("eraseHint")}</Notice>
        <Body>{join(account.label, account.appId)}</Body>
        <Button
          wrap
          variant="text"
          danger
          label={l("removeAccount")}
          disabled={busy}
          onPress={() => void run(a.remove)}
        />
        <Button wrap label={l("cancel")} variant="text" onPress={() => confirm(false)} />
        <Notice>{error}</Notice>
      </Stack>
    );
  return (
    <Stack>
      <Body>{join(account.label, account.region.toUpperCase(), account.sender, account.shared && l("shared"))}</Body>
      {account.personal ? (
        <Button wrap variant="text" label={l("disconnect")} disabled={busy} onPress={() => void run(a.disconnect)} />
      ) : null}
      {account.admin ? (
        <>
          <Pick
            title={l("configuration")}
            value={a.active}
            values={["overview", "access", "health"] as const}
            change={a.select}
          />
          {a.active === "overview" ? (
            <>
              <Field title={l("name")} value={setup.label} change={(label) => patch({ label })} />
              <Check title={l("enabled")} value={setup.enabled} change={(enabled) => patch({ enabled })} />
              <Check title={l("writes")} value={settings.writes} change={(writes) => change({ writes })} />
              {settings.writes && (
                <Check
                  title={l("conversationActionsOnly")}
                  hint={l("conversationActionsHint")}
                  value={!!settings.conversationActionsOnly}
                  change={(v) => change({ conversationActionsOnly: v || undefined })}
                />
              )}
              <Check
                title={l("includeContacts")}
                value={settings.includeContacts}
                change={(includeContacts) => change({ includeContacts })}
              />
              <Check
                title={l("includeTickets")}
                value={settings.includeTickets}
                change={(includeTickets) => change({ includeTickets })}
              />
              <Heading word="fields" />
              <GroupedList>
                {dataFields.map((k) => (
                  <GroupedRow
                    labelLines={0}
                    key={k}
                    label={l(k)}
                    toggle={settings.fields.includes(k)}
                    onPress={() => change({ fields: editList(settings.fields, k) })}
                  />
                ))}
              </GroupedList>
              <Field
                title={l("historyDays")}
                value={String(settings.historyDays)}
                change={(v) => change({ historyDays: Number(v) })}
              />
              <Field
                title={l("retention")}
                value={String(setup.retentionDays)}
                change={(v) => patch({ retentionDays: Number(v) })}
              />
              {!settings.service && (
                <Field
                  title={l("timer")}
                  value={String(setup.replySlaMinutes ?? "")}
                  change={(v) => patch({ replySlaMinutes: v ? Number(v) : null })}
                />
              )}
              {settings.mappings.some((p) => p.deskRole === "supervisor") && (
                <ServiceSettings value={settings.service} set={(service) => change({ service })} />
              )}
              <Heading word="webhook" />
              <Body>{account.admin.webhook}</Body>
              <Button wrap variant="text" danger label={l("removeAccount")} onPress={() => confirm(true)} />
            </>
          ) : null}
          {a.active === "access" ? <Access a={a} /> : null}
          {a.active === "health" ? (
            <>
              <Body>{join(l("latest"), time(account.lastSuccess), account.errorCode)}</Body>
              {health.isError ? (
                <Notice>{message(health.error)}</Notice>
              ) : health.data ? (
                <>
                  <Notice>{join(l("pending"), health.data.pending, health.data.code)}</Notice>
                  {health.data.drafts && <Notice>{draftSummary(health.data.drafts, l)}</Notice>}
                  {health.data.failed.map((evt) => (
                    <Button
                      wrap
                      key={evt.id}
                      label={join(l("retry"), evt.topic, evt.code, time(evt.receivedAt))}
                      disabled={busy}
                      variant="secondary"
                      onPress={() => void run(() => a.recover(evt.id))}
                    />
                  ))}
                </>
              ) : null}
              <Button
                variant="secondary"
                label={l("recover")}
                disabled={busy}
                onPress={() => void run(() => a.recover())}
              />
            </>
          ) : (
            <Button
              wide
              wrap
              label={l("preview")}
              variant="primary"
              disabled={busy}
              onPress={() => void run(a.verify)}
            />
          )}
        </>
      ) : null}
      <Notice>{error}</Notice>
    </Stack>
  );
}
function PolicyReview({ a, preview }: { a: Admin; preview: NonNullable<Admin["preview"]> }) {
  const { l, time } = useLabels();
  const { summary, operators } = usePolicyReview(a, preview, l, time);
  return (
    <Stack>
      <Facts values={summary} />
      {operators.map((op) => (
        <Stack key={op.id}>
          <Body>{join(l("operator"), op.name)}</Body>
          <Facts values={op.facts} />
        </Stack>
      ))}
    </Stack>
  );
}
function Access({ a }: { a: Admin }) {
  const { l } = useLabels();
  const { orgId, account, settings, change, mapping: m, map, current, choose } = a;
  const { people, roles, agents, channels } = useSupportDirectory(orgId);
  const [search, filter] = useState("");
  const [opened, expand] = useState("");
  const visible = people.filter((p) => p.id === current || p.name.toLowerCase().includes(search.trim().toLowerCase()));
  const dir = account.admin?.dir;
  if (!dir) return null;
  return (
    <Stack>
      <Notice>{l("accessIntro")}</Notice>
      <Field title={l("searchPeople")} value={search} change={filter} />
      <Named title={l("operator")} value={current} items={visible} none={l("select")} change={choose} />
      {current ? (
        <>
          <Named
            title={l("identity")}
            value={m.providerAdminId ?? ""}
            none={l("none")}
            items={dir.admins}
            change={(v) => map({ providerAdminId: v || null })}
          />
          <Check
            title={l("shared")}
            value={m.useSharedSender}
            hint={l("senderHint")}
            change={(useSharedSender) => map({ useSharedSender })}
          />
          <Heading word="inboxes" />
          <GroupedList>
            {[
              { id: "unassigned", name: l("unassigned") },
              ...dir.teams.map((t) => ({ id: "team:" + t.id, name: t.name || t.id })),
            ].map((t) => (
              <GroupedRow
                labelLines={0}
                key={t.id}
                label={t.name}
                toggle={m.queueIds.includes(t.id)}
                onPress={() => map({ queueIds: editList(m.queueIds, t.id) })}
              />
            ))}
          </GroupedList>
          <Heading word="roles" />
          <GroupedList>
            {roles.map((v) => (
              <GroupedRow
                labelLines={0}
                key={v.id}
                label={v.name}
                toggle={m.roleIds.includes(v.id)}
                onPress={() => map({ roleIds: editList(m.roleIds, v.id) })}
              />
            ))}
          </GroupedList>
          <Pick
            title={l("deskRole")}
            values={["operator", "supervisor"] as const}
            value={m.deskRole ?? ""}
            display={(v) => (v ? l(v) : l("legacyAccess"))}
            change={(v) => {
              if (v) a.chooseProfile(v);
            }}
          />
          <Notice>{l("profileHint")}</Notice>
          {permissionSections(m).map((section) => {
            const key = current + ":" + section.label;
            const show = opened === key;
            return (
              <Stack key={key}>
                <GroupedList>
                  <GroupedRow
                    label={l(section.label) + " · " + section.selected.length + "/" + section.keys.length}
                    labelLines={0}
                    expanded={show}
                    onPress={() => expand(show ? "" : key)}
                  />
                </GroupedList>
                {show && (
                  <>
                    {section.label === "managedPermissions" && <Notice>{l("managedPermissionsHint")}</Notice>}
                    <GroupedList>
                      {section.keys.map((r) => (
                        <GroupedRow
                          labelLines={0}
                          key={r}
                          label={l(r)}
                          toggle={section.selected.includes(r)}
                          onPress={() => map({ rights: section.update(editList(section.selected, r)) })}
                        />
                      ))}
                    </GroupedList>
                  </>
                )}
              </Stack>
            );
          })}
          <Heading word="access" />
          <GroupedList>
            {grants
              .filter((g) => g !== "read" && !(m.deskRole === "operator" && g === "bulk"))
              .map((g) => (
                <GroupedRow
                  labelLines={0}
                  key={g}
                  label={l(g)}
                  toggle={m.grants.includes(g)}
                  onPress={() => map({ grants: editList(m.grants, g) })}
                />
              ))}
          </GroupedList>
          {m.grants.includes("panels") && (
            <Check
              title={l("panelActions")}
              hint={l("panelActionHint")}
              value={a.panelActions(m)}
              change={(panelActions) => map({ panelActions })}
            />
          )}
          {a.mapped ? <Button wrap label={join(l("remove"), l("operator"))} variant="text" onPress={a.forget} /> : null}
        </>
      ) : null}
      <Named
        title={l("assistant")}
        value={settings.assistantId ?? ""}
        items={agents}
        none={l("none")}
        change={(id) => change({ assistantId: id || null })}
      />
      <Check
        title={l("draftOptIn")}
        value={!!settings.autoDraftFor}
        disabled={!a.canDraft && !settings.autoDraftFor}
        change={a.drafts}
      />
      <Notice>{l(a.canDraft ? "draftTerms" : "draftPermission")}</Notice>
      {settings.autoDraftFor ? (
        <Pick
          title={l("draftDailyLimit")}
          values={a.draftLimits}
          value={a.draftLimit}
          change={a.setDraftLimit}
          display={(value) => value}
        />
      ) : null}
      <Heading word="escalate" />
      <GroupedList>
        {channels.map((c) => (
          <GroupedRow
            labelLines={0}
            key={c.id}
            label={c.name}
            toggle={settings.escalationChannels.includes(c.id)}
            onPress={() => change({ escalationChannels: editList(settings.escalationChannels, c.id) })}
          />
        ))}
      </GroupedList>
      <Heading word="panels" />
      <GroupedList>
        {a.catalog.data?.installed
          .filter((p) => p.enabled)
          .map((p) => (
            <GroupedRow
              labelLines={0}
              key={p.id}
              label={panelTitle(l, p.name)}
              toggle={settings.panels.includes(p.id)}
              onPress={() => change({ panels: editList(settings.panels, p.id) })}
            />
          ))}
      </GroupedList>
    </Stack>
  );
}
