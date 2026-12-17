import {
  type NoticeCategory,
  useMachines,
  useNoticePrefs,
  useSetChatPrefs,
  useSetMentionsAndRequestsOnly,
  useSetNoticePref,
} from "@agenteschat/client";
import { type Availability, defaultAvailability, modes, scopes } from "@agenteschat/client/lib/inbox-options";
import { Button, Card, CardHeader, Chip, Icon, Select, SettingRow, SettingRows, Switch } from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LoadingLine } from "@/components/Loading";
import { OpenOnPhoneDialog } from "@/components/OpenOnPhone";
import { useOrg } from "@/components/org-context";
import { SurfacePrefRow } from "@/components/SurfaceLink";
import { OpenThisMacButton } from "@/components/ThisMac";
import { useBrowserNotices } from "@/components/WebPush";
import { desktopHasSettingsLayer, inDesktopApp } from "@/lib/desktop";
import { useToast } from "@/lib/toast";

/** Kinds whose name says it all: no ⓘ beside them. */
const PLAIN: ReadonlySet<NoticeCategory> = new Set(["waiting", "tasks", "reactions", "computers"]);

/**
 * Configurações › Notificações (ADR 0071 §8): where notifications reach me (this browser, my phone, the Mac app),
 * then one switch per kind for this workspace. The inbox keeps everything; these choose what becomes a push or a
 * banner.
 */
export function NoticePrefsSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const prefs = useNoticePrefs(org.id);
  const set = useSetNoticePref(org.id);
  const setOnly = useSetMentionsAndRequestsOnly(org.id);
  const only = prefs.data?.mentionsAndRequestsOnly;
  const browser = useBrowserNotices();
  const phones = prefs.data?.phones ?? 0;
  const [phoneCode, setPhoneCode] = useState(false);

  return (
    <>
      <Card aria-labelledby="notice-where">
        <CardHeader id="notice-where" title={t("noticePrefs.whereTitle")} />
        <SettingRows>
          {browser.shown && !inDesktopApp() && (
            <SettingRow
              id="notice-browser"
              title={t("noticePrefs.browser")}
              hint={browser.blocked ? undefined : t("shell.browserNoticesHint")}
              status={browser.blocked && t("shell.browserNoticesBlocked")}
            >
              <Switch
                checked={browser.on}
                onCheckedChange={browser.change}
                disabled={browser.blocked || browser.busy}
                aria-label={t("noticePrefs.browser")}
              />
            </SettingRow>
          )}
          <SettingRow
            id="notice-phone"
            title={t("noticePrefs.phone")}
            hint={t(phones > 0 ? "noticePrefs.phoneOn" : "noticePrefs.phoneOff")}
          >
            {prefs.data &&
              (phones > 0 ? (
                <Chip icon="check" tone="done">
                  {t("noticePrefs.on")}
                </Chip>
              ) : (
                <Button size="sm" icon="phone" aria-label={t("shell.openOnPhone")} onClick={() => setPhoneCode(true)}>
                  {t("noticePrefs.phoneOpen")}
                </Button>
              ))}
          </SettingRow>
          <SettingRow id="notice-mac" title={t("noticePrefs.mac")} hint={t("noticePrefs.macHelp")}>
            {!inDesktopApp() ? (
              <Button asChild size="sm">
                <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "download" }}>
                  <Icon name="download" />
                  {t("noticePrefs.macGet")}
                </Link>
              </Button>
            ) : (
              // In the app its notifications are the app's own choice, made in its settings.
              desktopHasSettingsLayer() && (
                <OpenThisMacButton section="app" focus="notifications">
                  {t("settings.thisDevice.section.app")}
                </OpenThisMacButton>
              )
            )}
          </SettingRow>
          <SurfacePrefRow />
        </SettingRows>
        <OpenOnPhoneDialog open={phoneCode} onClose={() => setPhoneCode(false)} />
      </Card>

      <Card aria-labelledby="notice-what">
        <CardHeader id="notice-what" title={t("noticePrefs.whatTitle")} />
        {prefs.data ? (
          <SettingRows>
            {only !== undefined && (
              <SettingRow
                id="notice-focus"
                title={t("noticePrefs.mentionsAndRequestsOnly")}
                hint={t("noticePrefs.mentionsAndRequestsHelp")}
              >
                <Switch
                  checked={only}
                  disabled={setOnly.isPending || set.isPending}
                  onCheckedChange={(on) =>
                    setOnly.mutate(on, { onError: () => toast.show(t("noticePrefs.failed"), "error") })
                  }
                  aria-label={t("noticePrefs.mentionsAndRequestsOnly")}
                />
              </SettingRow>
            )}
            {!only &&
              prefs.data.categories.map((c) => (
                <SettingRow
                  key={c.id}
                  id={`notice-${c.id}`}
                  title={t(`noticePrefs.category.${c.id}.title`)}
                  hint={PLAIN.has(c.id) ? undefined : t(`noticePrefs.category.${c.id}.help`)}
                >
                  <Switch
                    checked={c.on}
                    onCheckedChange={(on) =>
                      set.mutate(
                        { category: c.id, on },
                        { onError: () => toast.show(t("noticePrefs.failed"), "error") },
                      )
                    }
                    aria-label={t(`noticePrefs.category.${c.id}.title`)}
                  />
                </SettingRow>
              ))}
          </SettingRows>
        ) : prefs.isError ? (
          <p className="muted">{t("noticePrefs.loadFailed")}</p>
        ) : (
          <LoadingLine width={320} />
        )}
      </Card>
      <AvailabilitySettings />
    </>
  );
}

function AvailabilitySettings() {
  const { t } = useTranslation();
  const toast = useToast();
  const { org } = useOrg();
  const orgId = org.id;
  const pref = org?.chatPrefs?.availability ?? defaultAvailability;
  const machines = useMachines(orgId, pref.scope === "selected");
  const save = useSetChatPrefs(orgId);
  const set = (patch: Partial<Availability>) =>
    save.mutate(
      { availability: { ...pref, ...patch } },
      { onError: () => toast.show(t("noticePrefs.failed"), "error") },
    );
  const rows = (["scope", "down", "back"] as const).map((key) => {
    const title = t(`inboxOptions.${key}`);
    const options = (key === "scope" ? scopes : modes).map((value) => ({
      key: value,
      value,
      label: t(`inboxOptions.${value}`),
    }));
    return (
      <SettingRow
        key={key}
        id={"availability-" + key}
        title={title}
        hint={key === "scope" ? t("inboxOptions.hint") : undefined}
      >
        <Select
          aria-label={title}
          disabled={save.isPending}
          options={options}
          value={pref[key]}
          onValueChange={(value) => set({ [key]: value })}
        />
      </SettingRow>
    );
  });
  const devices =
    pref.scope === "selected" &&
    machines.data?.map((m) => {
      const checked = pref.ids.includes(m.id);
      const toggle = () => set({ ids: checked ? pref.ids.filter((id) => id !== m.id) : [...pref.ids, m.id] });
      return (
        <SettingRow key={m.id} id={"availability-" + m.id} title={m.name}>
          <Switch checked={checked} aria-label={m.name} disabled={save.isPending} onCheckedChange={toggle} />
        </SettingRow>
      );
    });
  return (
    <Card>
      <SettingRows>
        {rows}
        {devices}
      </SettingRows>
    </Card>
  );
}
