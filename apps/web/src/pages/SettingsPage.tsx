import { useAuthConfig, useJoinRequests, useLinksShown } from "@agenteschat/client";
import { selfHosted, showsAbout } from "@agenteschat/client/lib/about";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { settingsSectionNameKey, settingsSectionTextKey } from "@agenteschat/client/lib/personal-view";
import { settingsTabs } from "@agenteschat/client/lib/settings-nav";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { Alert, Icon, PageHeader, TabPanel, Tabs, useCentreCurrent, useScrollSides } from "@agenteschat/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentEmailSettings } from "@/components/AgentEmailSettings";
import type { ConnectStart } from "@/components/devices/ConnectDialog";
import { LoadingList } from "@/components/Loading";
import { useNavDrawer } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { PagePart } from "@/components/PagePart";
import { MyFace, OrgMark } from "@/components/ProfileMarks";
import { SettingsHeadSlot } from "@/components/SettingsHead";
import { ThisDeviceSettingsGroup } from "@/components/ThisMac";
import { usePersonalView } from "@/hooks/usePersonalView";
import type { RoleTab } from "@/lib/hub-tabs";
import { usePageTitle } from "@/lib/page-title";
import {
  AboutSection,
  AccountSection,
  AgentsAccessSection,
  AiAppsSection,
  AppearanceSection,
  ApprovalsSection,
  AppsDownloadSection,
  AuditSection,
  BillingSection,
  ChannelsSection,
  ConnectorsSection,
  DevicePage,
  DevicesSection,
  ExternalAgentsSection,
  GeneralSection,
  ImportExportSection,
  IntegrationAppsSection,
  InvitesPage,
  LinkedAccountsSection,
  MediaSettingsSection,
  MembersPage,
  NoticePrefsSection,
  PersonalAgentsAdminSection,
  RolesSection,
  StorageSection,
  UsageTabsSection,
  VaultSection,
  VoiceSettingsSection,
} from "./settings-code";
import {
  isSettingsSection,
  openedSection,
  SETTINGS_SECTIONS,
  type SettingsNavItem,
  type SettingsSection,
  settingsNavEntry,
  settingsNavModel,
  settingsShort,
  type UsageTab,
} from "./settings-sections";

/**
 * Settings: a left sub-nav and one section per URL (`/settings/connectors`, …).
 * Members only see what they can open.
 */
export function SettingsPage(props: ComponentProps<typeof Settings>) {
  // What this server offers decides the sections (`allowed`): the page waits for it, so none moves in afterwards.
  return useAuthConfig().isPending ? null : <Settings {...props} />;
}

function Settings({
  section,
  connected,
  outcome,
  review,
  mail,
  account,
  device,
  connect,
  agent,
  person,
  usageTab,
  role,
  tab,
  create,
  service,
}: {
  /** The section a link names; none (`/settings`): Geral for who opens it, else their first one. */
  section?: SettingsSection;
  connected?: string;
  /** Back from OAuth: what came in (`connected`, `reconnected`, `same_account`). */
  outcome?: string;
  review?: boolean;
  /** Back from Gmail/Outlook: `connected` or `failed`, and the mailbox (`account`). */
  mail?: string;
  account?: string;
  /** Devices → one device: a computer's id, or `phones/<id>` (`/settings/devices/{path}`). */
  device?: string;
  /** Devices, with the connect dialog open on this flow (the phone guide's link opens the Android one). */
  connect?: ConnectStart;
  /** Auditoria: the agent it opens filtered to. */
  agent?: string;
  /** Orçamento e uso › Pessoas: the person whose month opens (a limit's notice). */
  person?: string;
  /** IA e uso: the tab a link opens (Contas by default). */
  usageTab?: UsageTab;
  /** Cargos › one cargo (its id, `everyone` or `owner`) and its tab (`/settings/roles/{role}?tab=`). */
  role?: string;
  tab?: RoleTab;
  /** Cargos, with Criar cargo open (⌘K's "Criar cargo"). */
  create?: boolean;
  /** Conectores: the service whose page is open. */
  service?: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const server = useAuthConfig().data;
  // Linked accounts, for who has anything there: until that is known, only when it is the one open.
  const linksOpen = useLinksShown() ?? section === "links";
  const visible = SETTINGS_SECTIONS.filter((s) => s.allowed(org, server) && (s.id !== "links" || linksOpen));
  // A section a link names that this person can't open: their first one, their account, saying why. Opening the
  // settings with no section named has nothing to explain. Billing where no billing service runs, or Sobre and Voz on
  // agentes.chat Cloud, isn't about their role.
  const current = openedSection(section, org, server);
  const serverLacks =
    (section === "billing" && !server?.billingUrl) ||
    (section === "about" && !showsAbout(server)) ||
    (section === "voice" && !selfHosted(server)) ||
    (section === "email" && !org.agentMail) ||
    section === "links";
  const refused = section && current !== section && !serverLacks ? section : null;
  // One short list of entries, each a page whose tabs are the sections it holds, every other section under Advanced
  // (a personal workspace's own short list, ADR 0159 §3). A section's own address marks its entry.
  const personal = isPersonal(org);
  const opens = (id: SettingsSection) => visible.some((s) => s.id === id);
  // People joins a personal workspace's short list once someone else is a member (a family).
  const { others } = usePersonalView();
  const short = settingsShort(org, server, others);
  // The same list the desktop app's layer shows above This {{device}} (ADR 0265 §2).
  const nav = settingsNavModel(t, org, server, others);
  const open = visible.map((s) => s.id);
  const marked = settingsNavEntry(current, open, short);
  const tabs = settingsTabs(marked, open, short).filter(isSettingsSection);
  const waiting = useJoinRequests(org.id, tabs.includes("invites")).data?.length ?? 0;
  const inAdvanced = nav.advanced.some((s) => s.id === marked);
  const [opened, setOpened] = useState(inAdvanced);
  // A section of Advanced opened by its address (⌘K, a card, a notice) shows in the list in that same render (the
  // strip centres its key then), and the list stays open after leaving it.
  const advanced = opened || inAdvanced;
  useEffect(() => {
    if (inAdvanced) setOpened(true);
  }, [inAdvanced]);
  const strip = useRef<HTMLDivElement>(null);
  const compact = useNavDrawer()?.compact ?? false;
  const [headActs, setHeadActs] = useState<HTMLElement | null>(null);
  useCentreCurrent(strip, marked);
  const stripMore = useScrollSides(strip);
  const sectionName = (id: SettingsSection) => t(settingsSectionNameKey(org, id));
  // An entry's name in the list (`settingsNavModel`): a team's Workspace, People and Connectors hold more than the
  // section they open on.
  const entryName = (id: SettingsSection) =>
    [...nav.main, ...nav.advanced].find((e) => e.id === id)?.label ?? sectionName(id);
  // "Convites · Configurações · Acme": the entry shown, by its tab's name when another of its tabs is open.
  usePageTitle([current === marked ? entryName(marked) : sectionName(current), t("settings.title")]);
  const navigate = useNavigate();
  const link = (s: SettingsNavItem) => (
    <li key={s.id}>
      <Link
        to="/org/$orgId/settings/$section"
        params={{ orgId: org.id, section: s.id }}
        className="settings__link"
        aria-current={s.id === marked ? "page" : undefined}
      >
        {s.id === "account" ? <MyFace size="xs" /> : <Icon name={s.icon} size={18} />}
        {s.label}
      </Link>
    </li>
  );

  // Plan and billing stands on AI and usage's page: its own address opens that page at it, so the entry the list marks
  // is the page shown.
  const page = current === "billing" ? "usage" : current;
  const sections = (
    <>
      {current === "account" && <AccountSection />}
      {current === "appearance" && <AppearanceSection />}
      {current === "notifications" && <NoticePrefsSection />}
      {current === "links" && <LinkedAccountsSection />}
      {current === "download" && <AppsDownloadSection />}
      {current === "approvals" && <ApprovalsSection />}
      {current === "apps" && <AiAppsSection />}
      {current === "general" && <GeneralSection />}
      {current === "email" && <AgentEmailSettings />}
      {current === "members" && <MembersPage embedded />}
      {current === "invites" && <InvitesPage />}
      {current === "roles" && <RolesSection roleId={role} tab={tab} create={create} />}
      {current === "vault" && <VaultSection />}
      {current === "audit" && <AuditSection agent={agent} />}
      {current === "media" && <MediaSettingsSection />}
      {current === "voice" && <VoiceSettingsSection />}
      {current === "access" && <AgentsAccessSection agent={agent} />}
      {current === "integrations" && <IntegrationAppsSection />}
      {current === "external" && <ExternalAgentsSection />}
      {current === "channels" && (
        // In the Settings page's own chunk, loaded only on Settings (ADR 0309).
        <ChannelsSection
          openChannel={(channelId) =>
            navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId } })
          }
        />
      )}
      {current === "personal_agents" && (
        <>
          <div className="muted">
            {t(settingsSectionTextKey(org, "personal_agents"))}{" "}
            <Link className="ac-link" to="/org/$orgId/agents" params={{ orgId: org.id }}>
              {t("agentHubWeb.browse")}
            </Link>
          </div>
          <PersonalAgentsAdminSection />
        </>
      )}
      {current === "connectors" && (
        <>
          <Link className="ac-link" to="/org/$orgId/support" params={{ orgId: org.id }} search={{ settings: 1 }}>
            {t("supportInbox.title")}
          </Link>
          <ConnectorsSection
            connected={connected}
            outcome={outcome}
            review={review}
            mail={mail}
            account={account}
            service={service}
          />
        </>
      )}
      {current === "storage" && <StorageSection />}
      {current === "devices" && (device ? <DevicePage path={device} /> : <DevicesSection start={connect} />)}
      {page === "usage" && (
        <>
          <UsageTabsSection person={person} opens={usageTab} />
          {opens("billing") && (
            <SettingsPart id="billing" here={current === "billing"}>
              <BillingSection />
            </SettingsPart>
          )}
        </>
      )}
      {current === "import" && <ImportExportSection />}
      {current === "about" && <AboutSection />}
    </>
  );
  // Being deleted, what would change the workspace is greyed out in one place, as on the phone (`settingsFrozen`).
  const shown = (
    <PagePart part={device ?? page} fallback={<LoadingList count={4} avatar={false} trailing />}>
      {sections}
    </PagePart>
  );
  const body = settingsFrozen(org, current) ? (
    <fieldset className="settings__frozen" disabled>
      {shown}
    </fieldset>
  ) : (
    shown
  );

  return (
    <div className="settings page-split">
      <nav className="settings__nav" data-scroll-restoration-id="settings-nav" aria-label={t("settings.nav")}>
        {/* The pages' own header, as the inbox's list has. Whose settings: the workspace's, by its mark and name; a
            personal workspace's are the person's own and name no workspace (ADR 0159). On a phone the top bar over
            it already names the workspace. */}
        <PageHeader
          className="settings__head"
          title={t("settings.title")}
          meta={
            personal || compact ? undefined : (
              <span className="settings__org ac-iconline">
                <OrgMark logo={org.logo} size={18} />
                <span>{org.name}</span>
              </span>
            )
          }
        />
        <div className="settings__groups" ref={strip} data-more={stripMore}>
          <div className="settings__group">
            <ul>{nav.main.map(link)}</ul>
          </div>
          {nav.advanced.length > 0 && (
            <div className="settings__group">
              <ul>
                <li>
                  <button
                    type="button"
                    className="settings__link"
                    aria-expanded={advanced}
                    onClick={() => setOpened(!advanced)}
                  >
                    <Icon name={advanced ? "chevronDown" : "chevronRight"} size={18} />
                    {t("settings.advanced")}
                  </button>
                </li>
                {advanced && nav.advanced.map(link)}
              </ul>
            </div>
          )}
          {/* In the desktop app with its own settings layer: This {{device}}'s sections, opened there (ADR 0265 §2). */}
          <ThisDeviceSettingsGroup />
        </div>
      </nav>
      <div className="settings__body" data-scroll-restoration-id="settings-section">
        {refused && <Alert tone="neutral">{t("settings.notOpen", { section: sectionName(refused) })}</Alert>}
        {/* One header for every entry, its title first and then its tabs, so moving between entries moves neither;
            a section's own actions go on it (`SettingsHeadActions`). A role's page or a device's has its own title,
            the way back over it. */}
        {!((current === "roles" && role) || (current === "devices" && device)) && (
          <PageHeader
            level={2}
            title={entryName(marked)}
            actions={<span ref={setHeadActs} className="settings__head-acts ac-acts" />}
          />
        )}
        <SettingsHeadSlot.Provider value={headActs}>
          {tabs.length > 0 ? (
            <Tabs
              value={current}
              onValueChange={(section) =>
                void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
              }
              label={entryName(marked)}
              items={tabs.map((id) => ({
                value: id,
                label: id === "account" ? t("settings.tab.account") : sectionName(id),
                // Convites says how many wait on the person (ADR 0184).
                count: id === "invites" && waiting > 0 ? waiting : undefined,
              }))}
            >
              <TabPanel value={current}>{body}</TabPanel>
            </Tabs>
          ) : (
            body
          )}
        </SettingsHeadSlot.Provider>
      </div>
    </div>
  );
}

/**
 * A section that stands on another one's page: Plan and billing on AI and usage, a card with its own title (a second
 * page title there read as two pages in one). Opened by its own address (`here`), the page opens at it.
 */
function SettingsPart({ id, here, children }: { id: "billing"; here: boolean; children: ReactNode }) {
  const part = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!here) return;
    // After the router has put the page's scroll where it keeps it.
    const frame = requestAnimationFrame(() => part.current?.scrollIntoView?.({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, [here]);
  // Named by its card's title (`settings-part-<id>`).
  return (
    <section ref={part} className="settings__section settings__part" aria-labelledby={`settings-part-${id}`}>
      {children}
    </section>
  );
}
