import { useLinkPreview, useRefreshLinkPreview } from "@agenteschat/client";
import { useHiddenGithubLink } from "@agenteschat/client/lib/github-bookmarks";
import { cardLinks, type GithubPlace, githubSummary } from "@agenteschat/client/lib/github-draft";
import { previewLinks, previewThumbnailPath } from "@agenteschat/client/lib/preview-links";
import { siteName } from "@agenteschat/client/lib/sites";
import { githubRef } from "@agenteschat/live/github";
import { bodyTones } from "@agenteschat/ui/agent/engine";
import { useIsFocused } from "expo-router";
import { GithubActions } from "./GithubActions";

type CardMessage = GithubPlace & { editedAt?: string; meta?: { suppressedPreviews?: unknown } };

import { Image } from "expo-image";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { serverUrl } from "@/lib/server";
import { useOrgIdMaybe } from "@/providers/org";
import { Button, Icon, MESSAGE_CARD_X, PressScale, RADIUS, Text } from "@/ui";
import { openLink } from "../links/open-link";
import { useColors } from "../shared/hooks";
import { copyText } from "../shared/parts";
import { usePersonPhoto } from "../shared/photo";
import { SiteIcon } from "../shared/SiteIcon";
import { useMessageCardFrame } from "./look";

/** As wide as a file's card at most, so a card never reads as a page of its own. */
const MAX_WIDTH = 320;
/** The page's picture, square at the card's end. */
const THUMB = 64;

/** The host of an address (`https://www.tiktok.com/@a` → `www.tiktok.com`), or null. */
const hostOf = (href: string) => /^https:\/\/([^/?#:@]+)/i.exec(href)?.[1]?.toLowerCase() ?? null;

/**
 * The cards of the links in a message's words (`previewLinks`: its first three https addresses, never one of this
 * server), each the page's own words as the server read them (`useLinkPreview`, ADR 0278): its site with its icon, its
 * title, a line or two of what it is and its picture. A link the server can't read, or one an agent made up, shows no
 * card (its words still link it). `align`: my own message's cards stand at the end, under my bubble.
 */
export function LinkPreviews({
  body,
  message,
  align = "start",
}: {
  body: string;
  message: CardMessage;
  align?: "start" | "end";
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const suppressed = message.meta?.suppressedPreviews;
  const all = useMemo(
    () =>
      previewLinks(body, [serverUrl()], true).filter(
        (href) => !Array.isArray(suppressed) || !suppressed.includes(href),
      ),
    [body, suppressed],
  );
  const messageId = message.id;
  const near = useIsFocused();
  const githubLinks = all.filter((href) => githubRef(href));
  const { links, compact, grouped } = cardLinks(all, expanded === messageId);
  if (links.length === 0) return null;
  return (
    <>
      {links.map((href) => (
        <LinkPreviewCard
          key={messageId + href + (message.editedAt ?? "")}
          href={href}
          message={message}
          link={githubLinks.indexOf(href) + 1}
          near={near}
          compact={compact}
          align={align}
        />
      ))}
      {grouped && (
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={t(expanded === messageId ? "common.githubLess" : "common.showAllLinks")}
          onPress={() => setExpanded(expanded === messageId ? null : messageId)}
        >
          <Text>{t(expanded === messageId ? "common.githubLess" : "common.showAllLinks")}</Text>
        </PressScale>
      )}
    </>
  );
}

/** One link's card: nothing until the server has read the page, and nothing when it couldn't. */
function LinkPreviewCard({
  href,
  message,
  compact,
  link,
  near,
  align,
}: {
  href: string;
  message: CardMessage;
  compact: boolean;
  link: number;
  near: boolean;
  align: "start" | "end";
}) {
  const orgId = useOrgIdMaybe();
  const { t } = useTranslation();
  const { id: messageId, editedAt } = message;
  const [details, show] = useState(false);
  const place = { id: message.id, channelId: message.channelId, threadId: message.threadId, link, revision: editedAt };
  const [hidden, hide] = useHiddenGithubLink(orgId, place);
  const preview = useLinkPreview(hidden ? null : orgId, href, messageId, editedAt, near);
  const refresh = useRefreshLinkPreview(orgId, href, messageId, editedAt);
  const frame = useMessageCardFrame();
  const c = useColors();
  // Keyed by the picture it failed for: a card whose page changed its picture tries again.
  const [broken, setBroken] = useState<string | null>(null);
  const host = hostOf(href);
  const photo = usePersonPhoto(previewThumbnailPath(preview?.image));
  if (hidden || !preview?.title || !host) return null;
  const github = githubSummary(href, preview.description);
  const small = !details && (compact || preview.compact);
  const site = github
    ? [github.heading, github.stateKey ? t(github.stateKey) : null, github.attentionKey ? t(github.attentionKey) : null]
        .filter(Boolean)
        .join(" · ")
    : preview.siteName || siteName(host);
  const description = github ? github.details : preview.description;
  const image = photo && photo.uri !== broken ? photo : null;
  return (
    <>
      <PressScale
        haptic={false}
        fill={false}
        onPress={() => openLink(href)}
        accessibilityRole="link"
        accessibilityLabel={`${preview.title}, ${site}`}
        accessibilityHint={href}
        style={[styles.wrap, align === "end" && styles.end]}
        contentStyle={[styles.card, frame.style]}
      >
        <View style={styles.words}>
          <View style={styles.site}>
            {github ? (
              <Icon
                name={github.kind === "pull" ? "gitPull" : github.kind === "issue" ? "issue" : "code"}
                size={16}
                color={
                  github.attention === "failure"
                    ? c.danger
                    : github.attention
                      ? c.warn
                      : github.state === "merged"
                        ? bodyTones("violet")[2]
                        : github.state === "success" || github.state === "open"
                          ? c.ok
                          : github.state === "failure" || github.state === "closed"
                            ? c.danger
                            : ["pending", "changes_requested", "queued", "in_progress"].includes(github.state)
                              ? c.warn
                              : c.muted
                }
              />
            ) : (
              <SiteIcon host={host} />
            )}
            <Text variant="footnote" tone="muted" numberOfLines={github ? 2 : 1} style={styles.shrink}>
              {site}
            </Text>
          </View>
          <Text variant="cardTitle" numberOfLines={small ? 1 : 2}>
            {preview.title}
          </Text>
          {description && !small ? (
            <Text variant="small" tone="muted" numberOfLines={details ? undefined : 2}>
              {description}
            </Text>
          ) : null}
        </View>
        {image ? (
          <Image
            source={image}
            cachePolicy="none"
            contentFit="cover"
            recyclingKey={image.uri}
            onError={() => setBroken(image.uri)}
            style={[styles.thumb, { backgroundColor: c.sunken }]}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
        ) : null}
      </PressScale>
      {github && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            variant="text"
            label={t(details ? "common.githubLess" : "common.githubDetails")}
            onPress={() => show(!details)}
          />
          {details && (
            <>
              <GithubActions
                href={href}
                place={place}
                personal={preview.personalGithub}
                tasks={preview.githubTasks}
                refresh={refresh}
              />
              <Button variant="text" label={t("contextMenu.copyLink")} onPress={() => void copyText(href)} />
              <Button variant="text" label={t("common.reload")} onPress={refresh} />
              <Button variant="text" label={t("common.hideLinkPreview")} onPress={hide} />
            </>
          )}
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "stretch", maxWidth: MAX_WIDTH },
  end: { alignSelf: "flex-end", width: "100%" },
  // A message card's sides, 12 above and under (the spacing scale), its picture at the end with the card's gap.
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: MESSAGE_CARD_X,
    paddingVertical: 12,
  },
  words: { flex: 1, minWidth: 0, gap: 4 },
  // The site's icon on its line, its name beside it.
  site: { flexDirection: "row", alignItems: "center", gap: 8 },
  shrink: { flexShrink: 1 },
  thumb: { width: THUMB, height: THUMB, borderRadius: RADIUS.sm },
});
