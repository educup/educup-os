import { lazyDialog } from "@/lib/lazy-dialog";
import type { SettingsSection } from "./settings-sections";

/*
 * Each section of the settings with its own code, which comes when it opens: the page holds the list, the header and
 * the tabs. The routes ask for a section's code beside the page's (`preloadSettingsSection`), never after it.
 */

export const AboutSection = lazyDialog(() => import("@/components/AboutSettings").then((m) => m.AboutSection));
export const AccessMatrixSection = lazyDialog(() =>
  import("@/components/AccessLevels").then((m) => m.AccessMatrixSection),
);
export const AccountSection = lazyDialog(() => import("@/components/AccountSettings").then((m) => m.AccountSection));
export const AiAppsSection = lazyDialog(() => import("@/components/AiApps").then((m) => m.AiAppsSection));
export const AppearanceSection = lazyDialog(() =>
  import("@/components/AppearanceSettings").then((m) => m.AppearanceSection),
);
export const ApprovalsSection = lazyDialog(() => import("@/components/ApprovalCover").then((m) => m.ApprovalsSection));
export const AppsDownloadSection = lazyDialog(() =>
  import("@/components/AppsDownload").then((m) => m.AppsDownloadSection),
);
export const AuditSection = lazyDialog(() => import("@/components/Audit").then((m) => m.AuditSection));
export const BillingSection = lazyDialog(() => import("./settings/UsageSection").then((m) => m.BillingSection));
export const ChannelsSection = lazyDialog(() =>
  import("@/components/channels/ChannelsSettings").then((m) => m.ChannelsSection),
);
export const ConnectorsSection = lazyDialog(() => import("@/components/Connectors").then((m) => m.ConnectorsSection));
export const DevicePage = lazyDialog(() => import("@/components/devices/DevicePage").then((m) => m.DevicePage));
export const DevicesSection = lazyDialog(() =>
  import("@/components/devices/DevicesSection").then((m) => m.DevicesSection),
);
export const ExternalAgentsSection = lazyDialog(() =>
  import("@/components/ExternalAgents").then((m) => m.ExternalAgentsSection),
);
export const GeneralSection = lazyDialog(() => import("./settings/GeneralSection").then((m) => m.GeneralSection));
export const ImportExportSection = lazyDialog(() =>
  import("@/components/ImportFlow").then((m) => m.ImportExportSection),
);
export const IntegrationAppsSection = lazyDialog(() =>
  import("@/components/IntegrationApps").then((m) => m.IntegrationAppsSection),
);
export const InvitesPage = lazyDialog(() => import("./InvitesPage").then((m) => m.InvitesPage));
export const LinkedAccountsSection = lazyDialog(() =>
  import("@/components/SurfaceLink").then((m) => m.LinkedAccountsSection),
);
export const MediaSettingsSection = lazyDialog(() =>
  import("@/components/MediaSettings").then((m) => m.MediaSettingsSection),
);
export const MembersPage = lazyDialog(() => import("./MembersPage").then((m) => m.MembersPage));
export const NoticePrefsSection = lazyDialog(() =>
  import("@/components/NoticePrefs").then((m) => m.NoticePrefsSection),
);
export const PersonalAgentsAdminSection = lazyDialog(() =>
  import("@/components/PersonalAgentsAdmin").then((m) => m.PersonalAgentsAdminSection),
);
export const RolesSection = lazyDialog(() => import("@/components/roles/RolesSection").then((m) => m.RolesSection));
export const StorageSection = lazyDialog(() => import("@/components/StorageSettings").then((m) => m.StorageSection));
export const UsageTabsSection = lazyDialog(() => import("./settings/UsageSection").then((m) => m.UsageTabsSection));
export const VaultSection = lazyDialog(() => import("@/components/vault/VaultSection").then((m) => m.VaultSection));
export const VoiceSettingsSection = lazyDialog(() =>
  import("@/components/VoiceSettings").then((m) => m.VoiceSettingsSection),
);

const CODE: Partial<Record<SettingsSection, { load: () => Promise<unknown> }>> = {
  account: AccountSection,
  appearance: AppearanceSection,
  notifications: NoticePrefsSection,
  download: AppsDownloadSection,
  approvals: ApprovalsSection,
  apps: AiAppsSection,
  general: GeneralSection,
  members: MembersPage,
  invites: InvitesPage,
  roles: RolesSection,
  vault: VaultSection,
  audit: AuditSection,
  access: AccessMatrixSection,
  connectors: ConnectorsSection,
  integrations: IntegrationAppsSection,
  external: ExternalAgentsSection,
  personal_agents: PersonalAgentsAdminSection,
  channels: ChannelsSection,
  storage: StorageSection,
  devices: DevicesSection,
  usage: UsageTabsSection,
  billing: UsageTabsSection,
  import: ImportExportSection,
  media: MediaSettingsSection,
  voice: VoiceSettingsSection,
  about: AboutSection,
};

/** Asks for a section's code ahead of its page. A failure is nobody's news: the page asks again and says it. */
export const preloadSettingsSection = (section: SettingsSection) => Promise.allSettled([CODE[section]?.load()]);
/** The same for one device's page, under Devices. */
export const preloadDevicePage = () => Promise.allSettled([DevicePage.load()]);
