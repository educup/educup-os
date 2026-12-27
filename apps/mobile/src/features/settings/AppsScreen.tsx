import type { ConnectedApp, PersonalToken } from "@agenteschat/client";
import { useAppActions, useApps } from "@agenteschat/client";
import { appFacts, appMark, appsSettingsUrl, tokenFacts, visibleAppLinks } from "@agenteschat/client/lib/apps";
import { settingsFrozen } from "@agenteschat/client/lib/deletion";
import { errorText } from "@agenteschat/client/lib/errors";
import { studioConsent } from "@agenteschat/client/lib/studio-consent";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import {
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  ProviderLogo,
  SearchField,
  SkeletonList,
  useToast,
} from "@/ui";
import { openPage } from "../ai/parts";
import { LoadFailed } from "../shared/FirstUse";
import { errorHaptic, Loaded, successHaptic } from "../shared/parts";
import { AppProjects } from "./AppProjects";
import { CommandBlock, chooseAction, confirmAction, Gap, SettingsPage } from "./parts";

/**
 * Configurações › Apps de IA (ADR 0119), as the web's: this server's address, the apps connected here and the personal
 * tokens, each disconnected or revoked from its row's actions. Connecting an app and creating a token open the web,
 * where the steps and the shown-once token fit.
 */
export function AppsScreen() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const [search, setSearch] = useState("");
  const list = useApps(orgId);
  const catalog = list.isError ? undefined : list.data?.catalog;
  const links = visibleAppLinks(catalog, orgId, search);
  const { disconnect, revokeToken } = useAppActions(orgId);
  const title = t("settings.section.apps");
  const connect = () => openPage(appsSettingsUrl(serverUrl(), orgId));
  if (!list.data) {
    return (
      <SettingsPage title={title}>
        {list.isError ? <LoadFailed onRetry={() => void list.refetch()} /> : <SkeletonList rows={4} />}
      </SettingsPage>
    );
  }
  const data = list.data;
  const drop = (kind: "app" | "token", item: ConnectedApp | PersonalToken) => {
    const app = kind === "app";
    const mutation = app ? disconnect : revokeToken;
    chooseAction(
      item.name,
      [
        {
          label: app ? t("apps.disconnect") : t("apps.tokens.revoke"),
          destructive: true,
          onPress: () =>
            confirmAction({
              title: t(app ? "apps.disconnectTitle" : "apps.tokens.revokeTitle", { name: item.name }),
              text: t(app ? "apps.disconnectText" : "apps.tokens.revokeText"),
              action: app ? t("apps.disconnect") : t("apps.tokens.revoke"),
              cancel: t("common.cancel"),
              onConfirm: () =>
                mutation.mutate(item.id, {
                  onSuccess: () => {
                    successHaptic();
                    toast({
                      title: app ? t("apps.disconnected", { name: item.name }) : t("apps.tokens.revoked"),
                      icon: "check",
                    });
                  },
                  onError: (err) => {
                    errorHaptic();
                    toast({ title: errorText(t, err), icon: "x" });
                  },
                }),
            }),
        },
      ],
      t("common.cancel"),
    );
  };
  return (
    <SettingsPage title={title} frozen={settingsFrozen(org, "apps")}>
      <Loaded>
        {catalog?.orgId === orgId && catalog.projects && <AppProjects key={orgId} catalog={catalog} />}
        {catalog?.orgId === orgId && catalog.items.length > 0 ? (
          <>
            <GroupedHeader>{t("apps.linkedTitle")}</GroupedHeader>
            <SearchField
              value={search}
              onChangeText={setSearch}
              placeholder={t("apps.linkedSearch")}
              accessibilityLabel={t("apps.linkedSearch")}
            />
            {links.length ? (
              <GroupedList>
                {links.map((item) => (
                  <GroupedRow
                    key={item.id}
                    label={item.name}
                    sub={item.category}
                    belowText={item.url}
                    chevron
                    onPress={() => openPage(item.url)}
                  />
                ))}
              </GroupedList>
            ) : (
              <GroupedFooter>{t("apps.linkedEmpty")}</GroupedFooter>
            )}
          </>
        ) : null}
        <GroupedHeader>{t("apps.server")}</GroupedHeader>
        <CommandBlock command={data.serverUrl} copiedTitle={t("apps.serverCopied")} />
        {/* Connecting is one row whether apps are connected or not: an empty state under the address repeated the
            line over it, its own title and a third sentence. */}
        <Gap />
        <GroupedList>
          <GroupedRow icon="plus" label={t("apps.connect")} chevron onPress={connect} />
        </GroupedList>
        {data.apps.length > 0 ? (
          <>
            <GroupedHeader>{t("apps.connected")}</GroupedHeader>
            <GroupedList>
              {data.apps.map((app) => {
                const mark = appMark(app);
                return (
                  <GroupedRow
                    key={app.id}
                    label={app.name}
                    sub={
                      studioConsent(i18n.language, app.resource)?.[app.access === "read" ? "read" : "write"] ??
                      t(`apps.access.${app.access}`)
                    }
                    belowText={appFacts(t, i18n.language, app)}
                    {...(mark.kind === "computer"
                      ? { icon: "laptop" as const }
                      : { leading: <ProviderLogo id={mark.kind === "brand" ? mark.id : mark.letter} size="row" /> })}
                    more
                    onPress={() => drop("app", app)}
                  />
                );
              })}
            </GroupedList>
          </>
        ) : null}
        <GroupedHeader
          hint={{ name: t("common.about", { label: t("apps.tokens.title") }), text: t("apps.tokens.text") }}
        >
          {t("apps.tokens.title")}
        </GroupedHeader>
        <GroupedList>
          {data.tokens.map((token) => (
            <GroupedRow
              key={token.id}
              icon="lock"
              label={token.name}
              sub={t(`apps.access.${token.access}`)}
              belowText={tokenFacts(t, i18n.language, token)}
              more
              onPress={() => drop("token", token)}
            />
          ))}
          <GroupedRow icon="plus" label={t("apps.tokens.create")} chevron onPress={connect} />
        </GroupedList>
      </Loaded>
    </SettingsPage>
  );
}
