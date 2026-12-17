import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow } from "@/ui";
import { ReorderList } from "@/ui/ReorderList";
import { Page } from "../me/parts";
import { type Destination, destinations, move } from "./layout";
import { updatePreferences, usePreferences } from "./preferences";
export function useStartLabel() {
  const { t } = useTranslation();
  return t(`mobile.workspace.${usePreferences().start}`);
}
export function StartPage() {
  const { t } = useTranslation();
  const { tabs, sections, start, hidden, hideHome } = usePreferences();
  const label = (key: string) =>
    key === "brief" || key === "documents"
      ? t(`notifications.filter.${key}`)
      : key === "routines"
        ? t("home.layout.routines")
        : key === "favorites"
          ? t("sidebarFavorites.title")
          : key === "overview"
            ? t("home.layout.overview")
            : t(`mobile.workspace.${key}`);
  const handle = (key: string) => t("mobile.homeLayout.move", { name: label(key) });
  const pages: Array<Destination | "last"> = [
    "last",
    ...(Object.keys(destinations) as Destination[]).filter((k) => k !== "threads" && !(hideHome && k === "home")),
  ];
  return (
    <Page title={label("customize")}>
      <GroupedHeader>{label("tabs")}</GroupedHeader>
      <GroupedList>
        <ReorderList
          items={tabs}
          keyOf={(k) => k}
          movable={tabs.length}
          handleLabel={handle}
          onMove={(from, to) => updatePreferences({ tabs: move(tabs, from, to - from) })}
          renderItem={(k) => (
            <GroupedRow
              label={label(k)}
              {...(k === "home"
                ? {
                    toggle: !hideHome,
                    onPress: () =>
                      updatePreferences({
                        hideHome: !hideHome,
                        ...(!hideHome && start === "home" ? { start: "chats" } : {}),
                      }),
                  }
                : {})}
            />
          )}
        />
      </GroupedList>
      <GroupedHeader>{label("home")}</GroupedHeader>
      <GroupedList>
        <ReorderList
          items={sections}
          keyOf={(k) => k}
          movable={sections.length}
          handleLabel={handle}
          onMove={(from, to) => updatePreferences({ sections: move(sections, from, to - from) })}
          renderItem={(k) => (
            <GroupedRow
              label={label(k)}
              toggle={!hidden.includes(k)}
              onPress={() =>
                updatePreferences({ hidden: hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k] })
              }
            />
          )}
        />
      </GroupedList>
      <GroupedHeader>{label("start")}</GroupedHeader>
      <GroupedList>
        {pages.map((k) => (
          <GroupedRow key={k} label={label(k)} checked={start === k} onPress={() => updatePreferences({ start: k })} />
        ))}
      </GroupedList>
      <GroupedFooter>{label("device")}</GroupedFooter>
    </Page>
  );
}
