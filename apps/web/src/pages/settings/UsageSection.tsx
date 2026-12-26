import type { Credential } from "@agenteschat/client";
import {
  useAddCredential,
  useAiHub,
  useComposioUsage,
  useCredentials,
  usePersonalKeyOverview,
  usePlatformKey,
  useRemoveCredential,
  useRemoveCredentialCopies,
  useRemovePersonalKey,
  useRotateCredential,
  useSettings,
  useUpdateSettings,
  useUsageReport,
  useWorkspaceUsesApi,
} from "@agenteschat/client";
import { keyRemovalText } from "@agenteschat/client/lib/ai-accounts";
import { keyAgents } from "@agenteschat/client/lib/ai-hub";
import { composioUsageText, showsComposioUsage } from "@agenteschat/client/lib/composio";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import { formatShortDate, formatUsd } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { settingsSectionNameKey, settingsSectionTextKey } from "@agenteschat/client/lib/personal-view";
import {
  canBeWorkspaceDefault,
  isProviderId,
  keyFacts,
  keyLooksValid,
  keyName,
  type ProviderId,
  providerGuess,
  providerLabel,
  providerOf,
  shownKeys,
} from "@agenteschat/client/lib/providers";
import { parseAmount } from "@agenteschat/client/lib/text";
import {
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  List,
  Locked,
  MenuItem,
  MoreMenu,
  ProviderLogo,
  SettingNote,
} from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AutoModelsRow } from "@/components/AutoModels";
import { AiAccountsActions, AiAccountsTab, AiRow, UsesButton } from "@/components/ai/AiHub";
import { EndpointForm } from "@/components/ai/EndpointForm";
import { JevSection } from "@/components/ai/Jev";
import { usePlanHold } from "@/components/ai/plan-hold";
import { BillingLinkButton } from "@/components/BillingLinkButton";
import { BillingMeters } from "@/components/Limits";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { UsageTabs } from "@/components/PeopleUsage";
import { ApiCard } from "@/components/PlanUsage";
import { KeyMismatch, KeyRefused, KeySite, ProviderKeySelect } from "@/components/ProviderKey";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import type { UsageTab } from "@/pages/settings-sections";

/**
 * Plano e cobrança (ADR 0079): people and files against the plan's limits; the plan, card and invoices live on the
 * billing service, opened signed in.
 */
export function BillingSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const title = t(settingsSectionNameKey(org, "billing"));
  return (
    <Card>
      <CardHeader
        id="settings-part-billing"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t(settingsSectionTextKey(org, "billing")) }}
      />
      <BillingMeters />
      <div className="ac-acts">
        <BillingLinkButton orgId={org.id} from="settings" variant="primary" icon="external">
          {t("billing.open")}
        </BillingLinkButton>
      </div>
    </Card>
  );
}

/**
 * The workspace's API keys in the list of "Contas" (`AiAccountsTab`), one row each: who uses it, its models (an
 * endpoint's) and ⋯ (make it the default, rotate, remove its copies, remove). A new one comes with "Adicionar IA".
 * Who doesn't manage them sees which there are.
 */
function KeyRows() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const allowed = can(org, "manage_credentials");
  const { hub } = useAiHub(org.id);
  const dir = useDirectory(org.id);
  const credentials = useCredentials(org.id, allowed);
  const settings = useSettings(org.id);
  const platform = usePlatformKey(org.id);
  const updateSettings = useUpdateSettings(org.id);
  const remove = useRemoveCredential(org.id);
  const removeCopies = useRemoveCredentialCopies(org.id);
  const toast = useToast();
  const [dialog, setDialog] = useState<
    | null
    | { type: "rotate"; cred: Credential }
    | { type: "remove"; cred: Credential }
    | { type: "copies"; cred: Credential }
    | { type: "models"; cred: Credential }
  >(null);
  const hold = usePlanHold();
  if (!allowed)
    return (
      <>
        {hub?.keys.map((k) => (
          <AiRow key={k.id} mark={k.provider} title={k.label} sub={keyFacts(t, k, k.isDefault)} />
        ))}
      </>
    );
  const all = (credentials.data ?? []).filter((c) => !c.revokedAt);
  const live = shownKeys(credentials.data ?? []);
  if (live.length === 0) return null;
  const usersOf = (c: Credential) => keyAgents(c, dir.agents);
  return (
    <>
      {live.map((c) => {
        const isDefault = settings.data?.defaultCredentialId === c.id;
        return (
          <AiRow key={c.id} mark={c.provider} title={c.label} sub={keyFacts(t, c, isDefault)}>
            <UsesButton source={{ key: c.id }} name={c.label} agentIds={usersOf(c).map((a) => a.id)} />
            <MoreMenu label={t("settings.keyMore", { label: c.label })}>
              {c.endpoint && (
                <MenuItem icon="layers" onSelect={() => setDialog({ type: "models", cred: c })}>
                  {t("endpoint.models")}
                </MenuItem>
              )}
              {!c.endpoint && !isDefault && canBeWorkspaceDefault(c.provider) && (
                <MenuItem
                  icon="check"
                  disabled={updateSettings.isPending}
                  onSelect={() => updateSettings.mutate({ defaultCredentialId: c.id })}
                >
                  {t("settings.makeDefault")}
                </MenuItem>
              )}
              {!hold && (
                <MenuItem icon="key" onSelect={() => setDialog({ type: "rotate", cred: c })}>
                  {t("settings.rotate")}
                </MenuItem>
              )}
              {c.copies ? (
                <MenuItem icon="repeat" onSelect={() => setDialog({ type: "copies", cred: c })}>
                  {t("settings.removeCopies")}
                </MenuItem>
              ) : null}
              <MenuItem icon="trash" danger onSelect={() => setDialog({ type: "remove", cred: c })}>
                {t("settings.remove")}
              </MenuItem>
            </MoreMenu>
          </AiRow>
        );
      })}
      <RotateKeyDialog cred={dialog?.type === "rotate" ? dialog.cred : undefined} onClose={() => setDialog(null)} />
      <Dialog
        open={dialog?.type === "models"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t("endpoint.modelsTitle", { name: dialog?.type === "models" ? dialog.cred.label : "" })}
        closeLabel={t("common.close")}
      >
        {dialog?.type === "models" && (
          <EndpointForm
            orgId={org.id}
            credential={dialog.cred}
            onCancel={() => setDialog(null)}
            onDone={() => setDialog(null)}
          />
        )}
      </Dialog>
      <Dialog
        open={dialog?.type === "remove"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t("settings.removeTitle", { label: dialog?.type === "remove" ? dialog.cred.label : "" })}
        description={
          dialog?.type === "remove"
            ? keyRemovalText(t, { ...dialog.cred, usedBy: usersOf(dialog.cred) }, all, platform.data === true)
            : ""
        }
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            loading={remove.isPending}
            onClick={() => {
              if (dialog?.type !== "remove") return;
              remove.mutate({ id: dialog.cred.id, purge: true, release: true }, { onSuccess: () => setDialog(null) });
            }}
          >
            {t("settings.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={dialog?.type === "copies"}
        onOpenChange={(o) => !o && setDialog(null)}
        title={t("settings.removeCopiesTitle", { label: dialog?.type === "copies" ? dialog.cred.label : "" })}
        description={t("settings.removeCopiesText")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button disabled={removeCopies.isPending} onClick={() => setDialog(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={removeCopies.isPending}
            loading={removeCopies.isPending}
            onClick={() => {
              if (dialog?.type !== "copies") return;
              removeCopies.mutate(dialog.cred.id, {
                onSuccess: ({ removed }) => {
                  toast.show(t("settings.copiesRemoved", { count: removed }));
                  setDialog(null);
                },
              });
            }}
          >
            {t("settings.removeCopies")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/** Under the list of AIs: that this server has a key of its own, the billing hold on keys and OpenRouter's models. */
function KeyNotes() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const allowed = can(org, "manage_credentials");
  const credentials = useCredentials(org.id, allowed);
  const platform = usePlatformKey(org.id);
  const hold = usePlanHold();
  const live = shownKeys(credentials.data ?? []);
  if (!allowed || live.length === 0) return null;
  const router = live.some((c) => c.provider === "openrouter");
  if (!platform.data && !hold && !router) return null;
  return (
    <div>
      {platform.data && <p className="small muted">{t("settings.platformAvailable")}</p>}
      {hold && <SettingNote icon="alert">{t("connectAi.key.closed")}</SettingNote>}
      {router && <AutoModelsRow />}
    </div>
  );
}

/** "Trocar a chave": the agents that use it go on with the new one at once. A new key comes with "Adicionar IA". */
function RotateKeyDialog({ cred, onClose }: { cred: Credential | undefined; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const rotate = useRotateCredential(org.id, true);
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const [apiKey, setApiKey] = useState("");
  const [touched, setTouched] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the form each time it opens
  useEffect(() => {
    setApiKey("");
    setTouched(false);
    setRefused(null);
  }, [cred]);
  // An endpoint's key (ADR 0146) has no published format: the server's 8-character floor is the whole check.
  const provider = cred && isProviderId(cred.provider) ? cred.provider : null;
  const valid = provider ? keyLooksValid(provider, apiKey) : apiKey.trim().length >= 8;
  const wrong = provider ? t(`onboarding.keyInvalid.${provider}`) : t("settings.keyInvalid");
  return (
    <Dialog
      open={cred !== undefined}
      onOpenChange={(o) => !o && onClose()}
      title={t("settings.rotateTitle", { label: cred?.label ?? "" })}
      description={t("settings.rotateHelp")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!valid || !cred) return;
          setRefused(null);
          rotate.mutate(
            { id: cred.id, apiKey: apiKey.trim() },
            {
              onError: (error) => {
                const refusal = keyRefusal(t, error);
                setRefused(refusal);
                if (!refusal) toast.show(errorText(t, error), "error");
              },
              onSuccess: (saved) => {
                toast.show(t("settings.rotated"));
                if (saved.check === "unchecked")
                  toast.show(t("connectAi.key.savedUnchecked", { provider: keyName(saved) }), "info");
                onClose();
              },
            },
          );
        }}
      >
        <Locked when={rotate.isPending}>
          <DialogBody>
            <Field
              label={t("settings.keyValue")}
              id="key-value-set"
              error={touched && !valid ? wrong : undefined}
              example={provider ? <KeySite provider={provider} /> : undefined}
            >
              <Input
                type="password"
                autoComplete="off"
                placeholder={provider ? providerOf(provider)?.placeholder : undefined}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </Field>
            {refused && <KeyRefused refusal={refused} />}
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button onClick={onClose} disabled={rotate.isPending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={rotate.isPending}>
            {t("settings.rotate")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function PersonalKeysGroup() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const keys = usePersonalKeyOverview(org.id);
  const remove = useRemovePersonalKey(org.id);
  const hold = usePlanHold();
  const [editing, setEditing] = useState<{ credential?: Credential } | null>(null);
  const [removing, setRemoving] = useState<Credential | null>(null);
  if (!keys.data) return null;
  return (
    <section className="aa-keys" aria-label={t("settings.personalKeysTitle")}>
      <div className="aa-group__head">
        <p className="aa-group__label">{t("settings.personalKeysTitle")}</p>
        {!hold && (
          <Button size="sm" variant="ghost" icon="plus" onClick={() => setEditing({})}>
            {t("settings.addKey")}
          </Button>
        )}
      </div>
      <p className="small muted">{t("settings.personalKeysHelp")}</p>
      <p className="small muted">
        {t("settings.personalKeysUsage", {
          tokens: new Intl.NumberFormat(i18n.language).format(keys.data.usage.tokens),
          cost: formatUsd(i18n.language, keys.data.usage.costUsd),
        })}
      </p>
      <List className="key-list">
        {keys.data.credentials.map((key) => (
          <div key={key.id} className="ac-list__row key-row ac-mediarow ac-mediarow--row">
            <span className="ac-mediarow__face">
              <ProviderLogo id={key.provider} size="sm" />
            </span>
            <span className="ac-mediarow__head">
              <b>{key.label}</b>
            </span>
            <span className="ac-mediarow__body small muted">{t("settings.keyEndsIn", { hint: key.keyHint })}</span>
            <span className="ac-mediarow__end">
              <MoreMenu label={t("settings.keyMore", { label: key.label })}>
                {!hold && (
                  <MenuItem icon="key" onSelect={() => setEditing({ credential: key })}>
                    {t("settings.rotate")}
                  </MenuItem>
                )}
                <MenuItem icon="trash" onSelect={() => setRemoving(key)}>
                  {t("settings.remove")}
                </MenuItem>
              </MoreMenu>
            </span>
          </div>
        ))}
      </List>
      <KeyDialog
        personal
        mode={editing ? (editing.credential ? "rotate" : "add") : null}
        cred={editing?.credential}
        onClose={() => setEditing(null)}
      />
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("settings.removeTitle", { label: removing?.label ?? "" })}
        description={t("settings.personalKeyRemoval")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setRemoving(null)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => removing && remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
          >
            {t("settings.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
}

/**
 * Adds or rotates a key. The Connect dialog (`ConnectAi`) opens it to add one with the provider it
 * guessed, or the key a person pasted in the chat, and hears when it was saved (`onAdded`).
 */
function KeyDialog({
  mode,
  cred,
  onClose,
  provider: suggested,
  apiKey: pasted,
  title,
  onAdded,
  personal = false,
}: {
  mode: "add" | "rotate" | null;
  cred: Credential | undefined;
  onClose: () => void;
  provider?: string;
  apiKey?: string;
  title?: string;
  onAdded?: (cred: Credential) => void;
  personal?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const add = useAddCredential(org.id, true, undefined, personal);
  const rotate = useRotateCredential(org.id, true, personal);
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const failed = (e: unknown) => {
    setRefused(keyRefusal(t, e));
    if (!keyRefusal(t, e)) toast.show(errorText(t, e), "error");
  };
  const unchecked = (saved: Credential) => {
    if (saved.check === "unchecked")
      toast.show(t("connectAi.key.savedUnchecked", { provider: keyName(saved) }), "info");
  };
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState<ProviderId>("anthropic");
  // "Outro provedor" (ADR 0146): its own form instead of a key's.
  const [custom, setCustom] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const [touched, setTouched] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the form each time it opens
  useEffect(() => {
    setLabel("");
    setApiKey(pasted ?? "");
    setWorkspaceId("");
    setProvider(providerGuess(pasted, suggested ?? cred?.provider));
    setCustom(!personal && mode === "add" && suggested === CUSTOM_PROVIDER);
    setTouched(false);
    setRefused(null);
  }, [mode, cred]);
  // An endpoint's key (ADR 0146) has no published format: the server's 8-character floor is the whole check.
  const endpointKey = cred?.provider === CUSTOM_PROVIDER;
  const valid = endpointKey ? apiKey.trim().length >= 8 : keyLooksValid(provider, apiKey);
  const error =
    !touched || valid ? undefined : mode === "add" ? (
      <KeyMismatch provider={provider} apiKey={apiKey} onPick={setProvider} />
    ) : endpointKey ? (
      t("settings.keyInvalid")
    ) : (
      t(`onboarding.keyInvalid.${provider}`)
    );
  const pending = add.isPending || rotate.isPending;
  const providerSelect = (
    <Field label={t("settings.provider")} id="key-provider">
      <ProviderKeySelect
        allowEndpoint={!personal}
        value={custom ? CUSTOM_PROVIDER : provider}
        disabled={pending}
        onChange={(v) => {
          setCustom(v === CUSTOM_PROVIDER);
          if (v !== CUSTOM_PROVIDER) setProvider(v);
        }}
      />
    </Field>
  );
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(o) => !o && onClose()}
      title={
        mode === "rotate"
          ? t("settings.rotateTitle", { label: cred?.label ?? "" })
          : (title ?? t("settings.addKeyTitle"))
      }
      description={mode === "rotate" ? t("settings.rotateHelp") : undefined}
      closeLabel={t("common.close")}
      size="sm"
    >
      {custom && mode === "add" ? (
        <EndpointForm
          orgId={org.id}
          lead={providerSelect}
          onCancel={onClose}
          onDone={(saved) => {
            onAdded?.(saved);
            onClose();
          }}
        />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!valid) return;
            setRefused(null);
            if (mode === "rotate" && cred) {
              rotate.mutate(
                { id: cred.id, apiKey: apiKey.trim() },
                {
                  onError: failed,
                  onSuccess: (saved) => {
                    toast.show(t("settings.rotated"));
                    unchecked(saved);
                    onClose();
                  },
                },
              );
            } else {
              add.mutate(
                {
                  provider,
                  label: label.trim() || providerLabel(provider),
                  apiKey: apiKey.trim(),
                  ...(provider === "anthropic" && workspaceId.trim() ? { workspaceId: workspaceId.trim() } : {}),
                },
                {
                  onError: failed,
                  onSuccess: (saved) => {
                    if (saved.reused) toast.show(t("settings.keyResaved"));
                    unchecked(saved);
                    onAdded?.(saved);
                    onClose();
                  },
                },
              );
            }
          }}
        >
          <Locked when={pending}>
            <DialogBody>
              {mode === "add" && providerSelect}
              {mode === "add" && (
                <Field label={t("settings.keyLabel")} id="key-label">
                  <Input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={t("settings.keyLabelPlaceholder", { provider: providerLabel(provider) })}
                  />
                </Field>
              )}
              <Field
                label={t("settings.keyValue")}
                id="key-value-set"
                error={error}
                example={endpointKey ? undefined : <KeySite provider={provider} />}
              >
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder={endpointKey ? undefined : providerOf(provider)?.placeholder}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </Field>
              {refused && <KeyRefused refusal={refused} />}
              {mode === "add" && provider === "anthropic" && (
                <Field
                  label={t("onboarding.anthropicWorkspace")}
                  id="key-ws-set"
                  hint={{
                    name: t("common.about", { label: t("onboarding.anthropicWorkspace") }),
                    text: t("onboarding.anthropicWorkspaceHelp"),
                  }}
                >
                  <Input
                    value={workspaceId}
                    onChange={(e) => setWorkspaceId(e.target.value)}
                    placeholder={t("settings.workspaceIdPlaceholder")}
                    autoComplete="off"
                  />
                </Field>
              )}
            </DialogBody>
          </Locked>
          <DialogFooter>
            <Button onClick={onClose} disabled={pending}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" loading={pending}>
              {mode === "rotate" ? t("settings.rotate") : t("settings.saveKey")}
            </Button>
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}

/**
 * IA e uso: Contas first (every AI and who uses it), Agentes (each agent's AI), then Consumo (ADR 0296: whether the AI
 * lasts until it renews, how much was used), with what bills per use and Composio's calls under it where there are any.
 */
export function UsageTabsSection({ person, opens }: { person?: string; opens?: UsageTab }) {
  const { org } = useOrg();
  const usesApi = useWorkspaceUsesApi(org.id);
  const composio = useComposioUsage(org.id);
  const summary = usesApi || (composio.data !== undefined && showsComposioUsage(composio.data));
  return (
    <>
      <AiAccountsActions />
      <UsageTabs
        {...(person ? { person } : {})}
        {...(opens ? { opens } : {})}
        accounts={
          <>
            <AiAccountsTab
              keys={<KeyRows />}
              notes={
                <>
                  <KeyNotes />
                  <PersonalKeysGroup />
                </>
              }
            />
            <JevSection />
          </>
        }
        {...(summary ? { summary: <UsageSection /> } : {})}
      />
    </>
  );
}

/**
 * IA e uso › Uso: what bills per use and Composio's calls. What bills per use (the API per agent, its
 * spend by kind, the default budget) shows only once the workspace uses the API (`workspaceUsesApi`): on plans alone
 * there is no budget to show. The accounts themselves, their permissions and order are "Contas de IA".
 */
function UsageSection() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const usesApi = useWorkspaceUsesApi(org.id);
  const allowed = can(org, "view_usage") && usesApi;
  const report = useUsageReport(org.id, allowed, true);
  // Calls, not money: every member sees them.
  const composio = useComposioUsage(org.id);
  return (
    <>
      {composio.data && showsComposioUsage(composio.data) && (
        <Card>
          <span className="small">{composioUsageText(t, i18n.language, composio.data)}</span>
        </Card>
      )}
      {usesApi && <ApiCard />}
      {allowed && (
        <Card aria-labelledby="sec-usage">
          <CardHeader id="sec-usage" title={t("settings.usageTitle")} />
          {report.isLoading && <LoadingList count={4} avatar={false} trailing />}
          {report.isError && !report.data && <ErrorState error={report.error} onRetry={() => void report.refetch()} />}
          {report.data && (
            <>
              <span className="small muted">
                {t("settings.usageTotal", {
                  amount: formatUsd(i18n.language, report.data.totalUsd),
                  since: formatShortDate(i18n.language, report.data.since),
                })}
              </span>
              <div>
                {report.data.byKind.map((k) => (
                  <div key={k.kind} className="connector-row">
                    <span className="connector-row__name">{t(`settings.kinds.${k.kind}`)}</span>
                    <span className="connector-row__granted tabular">
                      {t("settings.usageCalls", { count: k.calls })}
                    </span>
                    <span className="tabular">{formatUsd(i18n.language, k.costUsd)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </Card>
      )}
      {allowed && <DefaultBudgetCard />}
    </>
  );
}

/** Budget of every agent without its own; members only ever see percentages of it. */
function DefaultBudgetCard() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const settings = useSettings(org.id);
  const update = useUpdateSettings(org.id);
  const toast = useToast();
  const editable = can(org, "configure");
  const saved = settings.data?.defaultAgentBudgetUsd;
  const [value, setValue] = useState("");
  useEffect(() => {
    if (saved !== undefined) setValue(new Intl.NumberFormat(i18n.language).format(saved));
  }, [saved, i18n.language]);
  const amount = parseAmount(value);
  const invalid = value.trim() !== "" && !(amount > 0);
  const dirty = saved !== undefined && amount > 0 && amount !== saved;
  return (
    <Card aria-labelledby="sec-default-budget">
      <CardHeader id="sec-default-budget" title={t("settings.defaultBudgetTitle")} />
      <form
        className="row"
        style={{ gap: 12, alignItems: "flex-end" }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty) return;
          update.mutate(
            { defaultAgentBudgetUsd: amount },
            { onSuccess: () => toast.show(t("settings.defaultBudgetSaved")) },
          );
        }}
      >
        <Locked when={update.isPending}>
          <Field
            label={t("settings.defaultBudget")}
            id="set-default-budget"
            hint={{
              name: t("common.about", { label: t("settings.defaultBudget") }),
              text: t("settings.defaultBudgetHelp"),
            }}
            error={invalid ? t("agent.budgetInvalid") : undefined}
          >
            <Input
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              readOnly={!editable}
              disabled={saved === undefined}
            />
          </Field>
        </Locked>
        {editable && (
          <Button type="submit" variant="primary" disabled={!dirty || update.isPending} loading={update.isPending}>
            {t("common.save")}
          </Button>
        )}
      </form>
    </Card>
  );
}
