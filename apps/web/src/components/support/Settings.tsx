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
import {
  type Account,
  type DataField,
  dataFields,
  type Grant,
  grants,
  type Region,
} from "@agenteschat/client/lib/support-types";
import { Button, Disclosure } from "@agenteschat/ui";
import { useState } from "react";
import {
  Alert,
  Bar,
  Check,
  Choice,
  choiceOf,
  External,
  Line,
  Modal,
  named,
  Options,
  options,
  Stack,
  useAction,
  useLabels,
  Values,
} from "./common";
import { Interfaces } from "./Interfaces";
import { ServiceSettings } from "./Service";

type Props = { desk: Desk; select: (id: string) => void; exit: () => void };
export default function Settings(props: Props) {
  const { desk, select, exit } = props;
  const { list, account } = desk;
  const { l } = useLabels();
  const [region, change] = useState<Region>(account?.region ?? "us");
  const [adding, toggle] = useState(!account);
  const [auth, link] = useState("");
  const { busy, run, error } = useAction();
  if (!list) return null;
  const connectionId = adding ? undefined : account?.connectionId;
  const grant = async (purpose: "personal" | "workspace") => {
    link("");
    const { url } = await desk.root.post<{ url: string }>("oauth", { region, connectionId, purpose });
    link(url);
  };
  const install = async () => {
    const result = await desk.root.post<{ connectionId: string }>("private", { region, connectionId });
    await desk.refresh();
    select(result.connectionId);
    toggle(false);
  };
  return (
    <div className="sd-settings">
      <header className="sd-section">
        <Disclosure summary={l("accounts")} defaultOpen={!account?.admin || !account.enabled}>
          <Stack>
            <Bar>
              {account && list.manage && (
                <Button
                  size="sm"
                  onClick={() => {
                    toggle(!adding);
                    change(account.region);
                    link("");
                  }}
                >
                  {l(adding ? "cancel" : "addAccount")}
                </Button>
              )}
              {account?.policy && (
                <Button size="sm" onClick={exit}>
                  {l("home")}
                </Button>
              )}
            </Bar>
            {!list.oauth && !list.privateInstall && list.manage && <p>{l("unconfigured")}</p>}
            {list.manage && (list.oauth || list.privateInstall) && (
              <Stack>
                <Choice
                  label={l("region")}
                  value={region}
                  items={["us", "eu", "au"].map((value) => ({ value, label: value.toUpperCase() }))}
                  disabled={!!connectionId}
                  change={(v) => {
                    change(v as Region);
                    link("");
                  }}
                />
                <Bar>
                  {list.oauth && (
                    <Button disabled={busy} onClick={() => void run(() => grant("workspace"))}>
                      {l(connectionId ? "replace" : "connect")} · OAuth
                    </Button>
                  )}
                  {list.privateInstall && (
                    <Button disabled={busy} onClick={() => void run(install)}>
                      {l("privateInstall")}
                    </Button>
                  )}
                </Bar>
                <small>{l("syncNote")}</small>
              </Stack>
            )}
            {account?.policy && list.oauth && !adding && (
              <Stack>
                <small>{l("personalHint")}</small>
                <Bar>
                  <Button disabled={busy} onClick={() => void run(() => grant("personal"))}>
                    {l("personal")} · {l(account.personal ? "replace" : "connect")}
                  </Button>
                  {account.sender && (
                    <span>
                      {l("actualSender")} · {account.sender}
                    </span>
                  )}
                </Bar>
              </Stack>
            )}
            {auth && (
              <Bar>
                <External url={auth}>{l("authorize")}</External>
                <Button
                  size="sm"
                  onClick={() =>
                    void run(async () => {
                      await desk.refresh();
                      link("");
                    })
                  }
                >
                  {l("refresh")}
                </Button>
              </Bar>
            )}
            <Alert value={error} />
          </Stack>
        </Disclosure>
      </header>
      {account && !adding && <Manage {...props} account={account} />}
    </div>
  );
}
function Manage({ account, desk, select }: { account: Account } & Props) {
  const { l } = useLabels();
  const admin = useSettings(desk, account);
  const { active, select: tab, preview, commit, clear, setup, patch, change, verify, settings } = admin;
  const { error, busy, run } = useAction();
  const [remove, confirm] = useState(false);
  const erase = async () => {
    await admin.remove();
    select(desk.list?.items.find((a) => a.connectionId !== account.connectionId)?.connectionId ?? "");
  };
  return (
    <section className="sd-section">
      <Bar>
        <h2>
          {account.label} · {account.region.toUpperCase()}
        </h2>
        <span className="sd-state" data-open={account.enabled}>
          <span className="sd-dot" />
          {l(account.enabled ? "enabledStatus" : "disabled")}
        </span>
        {account.personal && (
          <Button size="sm" disabled={busy} onClick={() => void run(admin.disconnect)}>
            {l("disconnect")}
          </Button>
        )}
      </Bar>
      {account.admin && (
        <>
          <Bar>
            {(["overview", "access", "interfaces", "health"] as const).map((v) => (
              <Button
                key={v}
                size="sm"
                variant={active === v ? "well" : "ghost"}
                aria-pressed={active === v}
                onClick={() => tab(v)}
              >
                {l(v)}
              </Button>
            ))}
          </Bar>
          {active === "overview" && (
            <Stack>
              <Line label={l("name")} value={setup.label} change={(label) => patch({ label })} limit={180} />
              <Check title={l("enabled")} checked={setup.enabled} change={(enabled) => patch({ enabled })} />
              <Check title={l("writes")} checked={settings.writes} change={(writes) => change({ writes })} />
              {settings.writes && (
                <Check
                  title={l("conversationActionsOnly")}
                  hint={l("conversationActionsHint")}
                  checked={!!settings.conversationActionsOnly}
                  change={(v) => change({ conversationActionsOnly: v || undefined })}
                />
              )}
              <Check
                title={l("includeContacts")}
                checked={settings.includeContacts}
                change={(includeContacts) => change({ includeContacts })}
              />
              <Check
                title={l("includeTickets")}
                checked={settings.includeTickets}
                change={(includeTickets) => change({ includeTickets })}
              />
              {settings.includeContacts && (
                <Options
                  label={l("fields")}
                  value={settings.fields}
                  items={options(dataFields, l)}
                  change={(v) => change({ fields: v as DataField[] })}
                />
              )}
              <p>{l("syncNote")}</p>
              <div className="sd-form">
                <Line
                  type="number"
                  label={l("historyDays")}
                  value={String(settings.historyDays)}
                  change={(v) => change({ historyDays: Number(v) })}
                />
                <Line
                  type="number"
                  label={l("retention")}
                  value={String(setup.retentionDays)}
                  change={(v) => patch({ retentionDays: Number(v) })}
                />
                {!settings.service && (
                  <Line
                    type="number"
                    label={l("timer")}
                    value={String(setup.replySlaMinutes ?? "")}
                    change={(v) => patch({ replySlaMinutes: v ? Number(v) : null })}
                  />
                )}
              </div>
              {settings.mappings.some((p) => p.deskRole === "supervisor") && (
                <ServiceSettings value={settings.service} set={(service) => change({ service })} />
              )}
              <strong>{l("webhook")}</strong>
              <code>{account.admin.webhook}</code>
              <Bar>
                <Button size="sm" variant="danger" onClick={() => confirm(true)}>
                  {l("removeAccount")}
                </Button>
              </Bar>
            </Stack>
          )}
          {active === "access" && <Access admin={admin} />}
          {active === "interfaces" && <Interfaces admin={admin} />}
          {active === "health" && <Health admin={admin} />}
          {(active === "access" || active === "overview") && (
            <div className="sd-footer">
              <Button
                variant="primary"
                loading={busy}
                disabled={!setup.label.trim() || (setup.enabled && !settings.mappings.length)}
                onClick={() => void run(verify)}
              >
                {l("preview")}
              </Button>
            </div>
          )}
          {preview && (
            <Modal
              wide
              title={l("preview")}
              close={clear}
              actions={
                <Button loading={busy} variant="primary" onClick={() => void run(commit)}>
                  {l("apply")}
                </Button>
              }
            >
              <strong>
                {preview.workspace} · {preview.policy.label}
              </strong>
              <PolicyReview a={admin} preview={preview} />
              <Alert value={error} />
            </Modal>
          )}
          {remove && (
            <Modal
              title={l("removeAccount")}
              close={() => confirm(false)}
              actions={
                <Button variant="danger" loading={busy} onClick={() => void run(erase)}>
                  {l("remove")}
                </Button>
              }
            >
              <strong>{account.label}</strong>
              <p>{l("eraseHint")}</p>
              <Alert value={error} />
            </Modal>
          )}
        </>
      )}
      <Alert value={error} />
    </section>
  );
}
function PolicyReview({ a, preview }: { a: Admin; preview: NonNullable<Admin["preview"]> }) {
  const { l, time } = useLabels();
  const { summary, operators } = usePolicyReview(a, preview, l, time);
  return (
    <div className="sd-stack sd-policy">
      <Values values={summary} />
      {operators.map((op) => (
        <div className="sd-card" key={op.id}>
          <strong>{op.name}</strong>
          <Values values={op.facts} />
        </div>
      ))}
    </div>
  );
}
function Access({ admin: a }: { admin: Admin }) {
  const { l } = useLabels();
  const { orgId, account, settings, change, mapped, mapping: m, map, forget, current, choose, catalog } = a;
  const { people, roles, agents, channels } = useSupportDirectory(orgId);
  const [search, filter] = useState("");
  const matches = people.filter(
    (p) => p.id === current || p.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  const dir = account.admin?.dir;
  if (!dir) return null;
  return (
    <Stack>
      <p>{l("accessIntro")}</p>
      <Bar>
        {settings.mappings.map((v) => (
          <Button size="sm" key={v.userId} aria-pressed={v.userId === current} onClick={() => choose(v.userId)}>
            {people.find((p) => p.id === v.userId)?.name ?? v.userId}
          </Button>
        ))}
      </Bar>
      {people.length > 10 && <Line type="search" label={l("searchPeople")} value={search} change={filter} />}
      <Choice
        label={l("operator")}
        items={[choiceOf(l("select")), ...named(matches)]}
        value={current}
        change={choose}
      />
      {current && (
        <div className="sd-card">
          <Choice
            label={l("deskRole")}
            value={m.deskRole ?? ""}
            items={[...(m.deskRole ? [] : [choiceOf(l("legacyAccess"))]), ...options(["operator", "supervisor"], l)]}
            change={(v) => {
              if (v === "operator" || v === "supervisor") a.chooseProfile(v);
            }}
          />
          <small>{l("profileHint")}</small>
          <Choice
            label={l("identity")}
            items={[choiceOf(l("none")), ...named(dir.admins)]}
            value={m.providerAdminId ?? ""}
            change={(id) => map({ providerAdminId: id || null })}
          />
          <Check
            title={l("shared") + " · " + (dir.me.name ?? dir.me.id)}
            hint={l("senderHint")}
            checked={m.useSharedSender}
            change={(useSharedSender) => map({ useSharedSender })}
          />
          <small>{l("permissionHint")}</small>
          <Options
            label={l("inboxes")}
            items={[
              { value: "unassigned", label: l("unassigned") },
              ...dir.teams.map((v) => ({ value: "team:" + v.id, label: v.name ?? v.id })),
            ]}
            value={m.queueIds}
            change={(queueIds) => map({ queueIds })}
          />
          <Options label={l("roles")} items={named(roles)} value={m.roleIds} change={(roleIds) => map({ roleIds })} />
          <Options
            label={l("access")}
            items={options(
              grants.filter((g) => g !== "read" && !(m.deskRole === "operator" && g === "bulk")),
              l,
            )}
            value={m.grants.filter((g) => g !== "read")}
            change={(v) => map({ grants: ["read", ...(v as Grant[])] })}
          />
          {permissionSections(m).map((section) => (
            <Disclosure
              key={current + ":" + section.label}
              summary={l(section.label) + " · " + section.selected.length + "/" + section.keys.length}
            >
              <Stack>
                {section.label === "managedPermissions" && <small>{l("managedPermissionsHint")}</small>}
                <Options
                  permissions
                  label={l(section.label)}
                  items={options(section.keys, l)}
                  value={section.selected}
                  change={(v) => map({ rights: section.update(v) })}
                />
              </Stack>
            </Disclosure>
          ))}
          {m.grants.includes("panels") && (
            <Check
              title={l("panelActions")}
              hint={l("panelActionHint")}
              checked={a.panelActions(m)}
              change={(panelActions) => map({ panelActions })}
            />
          )}
          {mapped && (
            <Button size="sm" onClick={forget}>
              {l("remove")} · {l("operator")}
            </Button>
          )}
        </div>
      )}
      <Choice
        label={l("assistant")}
        value={settings.assistantId ?? ""}
        change={(assistantId) => change({ assistantId: assistantId || null })}
        items={[choiceOf(l("none")), ...named(agents)]}
      />
      <Check
        title={l("draftOptIn")}
        disabled={!a.canDraft && !settings.autoDraftFor}
        checked={!!settings.autoDraftFor}
        change={a.drafts}
        hint={l(a.canDraft ? "draftTerms" : "draftPermission")}
      />
      {settings.autoDraftFor && (
        <Choice
          label={l("draftDailyLimit")}
          value={a.draftLimit}
          change={a.setDraftLimit}
          items={a.draftLimits.map((value) => ({ value, label: value }))}
        />
      )}
      <Options
        label={l("escalate")}
        items={named(channels)}
        value={settings.escalationChannels}
        change={(escalationChannels) => change({ escalationChannels })}
      />
      <Options
        label={l("panels")}
        items={named(catalog.data?.installed.filter((v) => v.enabled) ?? []).map((p) => ({
          ...p,
          label: panelTitle(l, p.label),
        }))}
        value={settings.panels}
        change={(panels) => change({ panels })}
      />
    </Stack>
  );
}
function Health({ admin: a }: { admin: Admin }) {
  const { l, time, show, message } = useLabels();
  const { health, recover } = a;
  const { error, busy, run } = useAction();
  const info = health.data;
  if (health.isError) return <Alert value={message(health.error)} />;
  if (!info) return <p>{l("loading")}</p>;
  return (
    <Stack>
      <Values
        values={{
          pending: info.pending,
          latest: time(info.lastSuccess),
          nextAttempt: time(info.retry),
          failed: info.code && show(info.code),
        }}
      />
      {info.drafts && <p className={info.drafts.warning ? "sd-warning" : undefined}>{draftSummary(info.drafts, l)}</p>}
      <small>{l("retryHint")}</small>
      <Bar>
        <Button size="sm" disabled={busy} onClick={() => void run(() => recover())}>
          {l("recover")}
        </Button>
        <Button size="sm" onClick={() => void health.refetch()}>
          {l("refresh")}
        </Button>
      </Bar>
      {info.failed.map((r) => (
        <div key={r.id} className="sd-card">
          <strong>{r.topic}</strong>
          <small>
            {time(r.receivedAt)} · {r.attempts} · {r.code}
          </small>
          <Button size="sm" disabled={busy} onClick={() => void run(() => recover(r.id))}>
            {l("retry")}
          </Button>
        </div>
      ))}
      <Alert value={error} />
    </Stack>
  );
}
