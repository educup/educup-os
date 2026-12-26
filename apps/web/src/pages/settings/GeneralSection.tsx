import type { OrgSettings } from "@agenteschat/client";
import {
  useReceiptPreference,
  useServerTelemetry,
  useSetServerTelemetry,
  useSettings,
  useUpdateSettings,
} from "@agenteschat/client";
import { FIELD_LIMITS } from "@agenteschat/client/lib/field-limits";
import { can } from "@agenteschat/client/lib/permissions";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogBody,
  Icon,
  Input,
  overLimit,
  SettingRow,
  SettingRows,
  Switch,
  Textarea,
} from "@agenteschat/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceApprovalsRow } from "@/components/ApprovalsLevelDialog";
import { CaptchaRecoverySwitch } from "@/components/CaptchaSettings";
import { ModerationRow } from "@/components/Moderation";
import { useOrg } from "@/components/org-context";
import { OrgMark } from "@/components/ProfileMarks";
import { OrgLogoDialog } from "@/components/ProfilePhoto";
import { ReportProblem, useProblemReports } from "@/components/ReportProblem";
import { SettingsHeadActions } from "@/components/SettingsHead";
import { TeamMemoryCard } from "@/components/TeamMemory";
import { OpenThisMacButton, useLocalServerHere } from "@/components/ThisMac";
import { AccentRow } from "@/components/WorkspaceAccent";
import { WorkspaceDangerCard } from "@/components/WorkspaceDanger";
import { WorkspaceModeDialog } from "@/components/WorkspaceModeDialog";
import { ZoneSelect } from "@/components/ZoneSelect";
import { useTextLimit } from "@/hooks/useTextLimit";

/**
 * Geral: the org's rows, the context every agent reads, then a
 * tile per area with how it is now. Every change saves by itself: name on blur, zone on pick, context
 * while typing. In a personal workspace it is About you (ADR 0159 §3): the context first, in the person's words, then
 * the time zone, name, checks and mode, and no tiles.
 */
export function GeneralSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const settings = useSettings(org.id);
  const update = useUpdateSettings(org.id);
  const editable = can(org, "configure");
  const { preference, change } = useReceiptPreference(org.id);
  const personal = isPersonal(org);
  const [name, setName] = useState("");
  const [context, setContext] = useState("");
  const [timezone, setTimezone] = useState("");
  const [logo, setLogo] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [saved, setSaved] = useState(false);
  const loaded = useRef<string | null>(null);
  const contextTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const contextRef = useRef<HTMLTextAreaElement>(null);
  const contextLimit = useTextLimit(FIELD_LIMITS.workspaceContext);
  // Filled once per org: a refetch after a save must not undo what is being typed.
  useEffect(() => {
    if (!settings.data || loaded.current === org.id) return;
    loaded.current = org.id;
    setName(settings.data.name);
    setContext(settings.data.context);
    setTimezone(settings.data.timezone);
  }, [settings.data, org.id]);
  useEffect(
    () => () => {
      clearTimeout(contextTimer.current);
      clearTimeout(savedTimer.current);
    },
    [],
  );

  const save = (patch: Partial<OrgSettings>) => {
    if (!editable) return;
    update.mutate(patch, {
      onSuccess: () => {
        setSaved(true);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(false), 1800);
      },
    });
  };
  const saveName = () => {
    const next = name.trim();
    if (!next) {
      setName(settings.data?.name ?? "");
      return;
    }
    if (next !== settings.data?.name) save({ name: next });
  };
  const changeContext = (value: string) => {
    setContext(value);
    clearTimeout(contextTimer.current);
    if (overLimit(value, contextLimit)) return;
    contextTimer.current = setTimeout(() => save({ context: value }), 800);
  };
  const flushContext = () => {
    clearTimeout(contextTimer.current);
    if (settings.data && context !== settings.data.context && !overLimit(context, contextLimit)) save({ context });
  };
  const addIdea = (label: string) => {
    const value = `${context.replace(/\s*$/, "")}${context.trim() ? "\n\n" : ""}${label}: `;
    changeContext(value);
    requestAnimationFrame(() => {
      const el = contextRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(value.length, value.length);
    });
  };
  const ideas = (["who", "now", "never"] as const).map((k) => t(modeKey(org, `settings.contextIdeas.${k}` as const)));
  const orgName = name.trim() || org.name;
  const contextTitle = t(modeKey(org, "settings.contextTitle"), { name: orgName });
  const missing = ideas.filter((label) => !context.toLowerCase().includes(label.toLowerCase()));
  const actionCheck = t(modeKey(org, "settings.actionCheck"));

  // Personal (ADR 0159 §3): About you, the context first; the logo, which a personal workspace shows nowhere it
  // matters, stays a team's row (switching to team brings it back).
  const logoRow = !personal && (
    <SettingRow title={t("orgLogo.label")}>
      <OrgMark logo={org.logo} size={32} className="settings__org-logo" />
      {editable && (
        <Button size="sm" type="button" onClick={() => setLogo(true)}>
          {org.logo ? t("orgLogo.change") : t("orgLogo.add")}
        </Button>
      )}
    </SettingRow>
  );
  const nameRow = (
    <SettingRow title={t(modeKey(org, "settings.name"))} htmlFor="set-name">
      <Input
        id="set-name"
        spellCheck={false}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={saveName}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        readOnly={!editable}
      />
    </SettingRow>
  );
  const zoneRow = (
    <SettingRow title={t("settings.timezone")} hint={t("settings.timezoneHelp")}>
      <ZoneSelect
        value={timezone || "UTC"}
        onChange={(zone) => {
          setTimezone(zone);
          if (zone !== settings.data?.timezone) save({ timezone: zone });
        }}
        disabled={!editable}
        aria-label={t("settings.timezone")}
      />
    </SettingRow>
  );
  const checkRow = (
    <SettingRow title={actionCheck} hint={t(modeKey(org, "settings.actionCheckHelp"))}>
      <Switch
        id="set-action-check"
        checked={settings.data?.actionCheck ?? true}
        onCheckedChange={(on) => save({ actionCheck: on })}
        disabled={!editable || !settings.data}
      />
    </SettingRow>
  );
  // Whether people who join are guided to create their first agent (ADR 0264, addendum of 2026-12-14): off by default.
  const memberStepsRow = (
    <SettingRow title={t("settings.memberCreationSteps")} hint={t("settings.memberCreationStepsHelp")}>
      <Switch
        id="set-member-creation-steps"
        checked={settings.data?.memberCreationSteps ?? false}
        onCheckedChange={(on) => save({ memberCreationSteps: on })}
        disabled={!editable || !settings.data}
      />
    </SettingRow>
  );
  // Who the workspace is for (ADR 0159 §4): the mode it is in now and, for who configures it, the switch to the other.
  const modeRow = (
    <SettingRow
      title={t("settings.mode.label")}
      hint={t(personal ? "settings.mode.personalHelp" : "settings.mode.teamHelp")}
      value={t(personal ? "settings.mode.personal" : "settings.mode.team")}
    >
      {editable && (
        <Button size="sm" type="button" onClick={() => setSwitching(true)}>
          {t(personal ? "settings.mode.toTeam" : "settings.mode.toPersonal")}
        </Button>
      )}
    </SettingRow>
  );
  const workspaceCard = (
    <Card aria-label={t(modeKey(org, "settings.orgTitle"))}>
      <SettingRows>
        {personal ? zoneRow : logoRow}
        {!personal && <AccentRow />}
        {nameRow}
        {!personal && zoneRow}
        {checkRow}
        {memberStepsRow}
        <WorkspaceApprovalsRow />
        {(org.role === "owner" || can(org, "administrator")) && <ModerationRow />}
        {can(org, "administrator") && (
          <SettingRow title={t("messageHistory.setting")} hint={t("messageHistory.hint")}>
            <Switch
              aria-label={t("messageHistory.setting")}
              checked={preference.data?.enabled ?? true}
              onCheckedChange={(value) => change.mutate(value)}
              disabled={change.isPending || !preference.data}
            />
            {change.isError && <span role="alert">{t("messageHistory.error")}</span>}
          </SettingRow>
        )}
        {modeRow}
        <CaptchaRecoverySwitch />
      </SettingRows>
    </Card>
  );
  const contextCard = (
    <Card aria-labelledby="sec-context">
      <CardHeader
        id="sec-context"
        title={contextTitle}
        hint={{
          name: t("common.about", { label: contextTitle }),
          text: t("common.joinSentences", {
            a: t("settings.contextSubtitle"),
            b: t(modeKey(org, "settings.contextHelp"), { name: orgName }),
          }),
        }}
      />
      <Textarea
        ref={contextRef}
        rows={7}
        limit={contextLimit}
        value={context}
        onChange={(e) => changeContext(e.target.value)}
        onBlur={flushContext}
        readOnly={!editable}
        placeholder={t(modeKey(org, "settings.contextPlaceholder"))}
        aria-label={t(modeKey(org, "settings.context"))}
      />
      {editable && missing.length > 0 && (
        <div className="settings-ideas">
          <span>{t("settings.contextMissing")}</span>
          {missing.map((label) => (
            <Button key={label} size="sm" variant="ghost" icon="plus" onClick={() => addIdea(label)}>
              {label}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );

  return (
    <>
      <SettingsHeadActions>
        <span className="settings__saved" data-on={saved || undefined} role="status">
          {saved && (
            <>
              <Icon name="check" size={16} />
              {t("settings.savedShort")}
            </>
          )}
        </span>
      </SettingsHeadActions>
      {!editable && <p className="page__note">{t("settings.readOnly")}</p>}

      {personal ? contextCard : workspaceCard}
      {personal ? workspaceCard : contextCard}

      <TeamMemoryCard />

      <UsageStatisticsCard />
      <ProblemReportCard />
      {org.role === "owner" && !org.deletion && <WorkspaceDangerCard org={org} />}
      <OrgLogoDialog open={logo} onClose={() => setLogo(false)} />
      <WorkspaceModeDialog
        open={switching}
        to={personal ? "team" : "personal"}
        onClose={() => setSwitching(false)}
        onSwitched={(next) => setName(next.name)}
      />
    </>
  );
}

/**
 * The usage report's switch (ADR 0060 §5): the title, the switch and "Ver o que é enviado". Only the
 * installation's owner gets it (the API answers `null` to everyone else, and on agentes.chat itself).
 */
function UsageStatisticsCard() {
  const { t } = useTranslation();
  const telemetry = useServerTelemetry();
  const set = useSetServerTelemetry();
  const [open, setOpen] = useState(false);
  const here = useLocalServerHere();
  const data = telemetry.data;
  if (!data) return null;
  // Switched off in the app that runs this server: on that very computer, its Server on this {{device}} one click away.
  const inApp = data.envOff && data.report.install === "desktop" && here;
  return (
    <Card aria-labelledby="sec-telemetry">
      <CardHeader
        id="sec-telemetry"
        title={t("settings.telemetry.title")}
        action={
          <Button
            variant="link"
            onClick={() => {
              setOpen(true);
              void telemetry.refetch();
            }}
          >
            {t("settings.telemetry.see")}
          </Button>
        }
      />
      <SettingRows>
        <SettingRow
          title={t("settings.telemetry.label")}
          hint={t("settings.telemetry.help")}
          status={
            inApp
              ? t("settings.telemetry.envOffHere")
              : data.envOff &&
                t(data.report.install === "desktop" ? "settings.telemetry.envOffDesktop" : "settings.telemetry.envOff")
          }
          // Its way there on a line of its own: beside the words it would stand next to the switch, a second control.
          under={
            inApp && (
              <span>
                <OpenThisMacButton section="server" focus="telemetry">
                  {t("machines.thisMac.openServers")}
                </OpenThisMacButton>
              </span>
            )
          }
        >
          <Switch
            id="set-telemetry"
            checked={data.enabled && !data.envOff}
            onCheckedChange={(on) => set.mutate(on)}
            disabled={data.envOff || set.isPending}
          />
        </SettingRow>
      </SettingRows>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t("settings.telemetry.dialogTitle")}
        description={t("settings.telemetry.dialogText")}
        closeLabel={t("common.close")}
      >
        <DialogBody>
          <pre className="md__code" style={{ margin: 0, maxHeight: 420 }}>
            {JSON.stringify(data.report, null, 2)}
          </pre>
        </DialogBody>
      </Dialog>
    </Card>
  );
}

/** "Send a report" for anything not tied to one screen: self-hosted servers only. */
function ProblemReportCard() {
  const { t } = useTranslation();
  if (!useProblemReports()) return null;
  return (
    <Card aria-labelledby="sec-problem-report">
      <CardHeader id="sec-problem-report" title={t("problemReport.settingsTitle")} />
      <SettingRows>
        <SettingRow title={t("problemReport.settingsText")}>
          <ReportProblem place="settings" />
        </SettingRow>
      </SettingRows>
    </Card>
  );
}
