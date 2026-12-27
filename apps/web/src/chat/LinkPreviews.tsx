import { useLinkPreview, useRefreshLinkPreview } from "@agenteschat/client";
import { useHiddenGithubLink } from "@agenteschat/client/lib/github-bookmarks";
import { cardLinks, type GithubPlace, githubSummary } from "@agenteschat/client/lib/github-draft";
import { previewLinks, previewThumbnailPath } from "@agenteschat/client/lib/preview-links";
import { siteName } from "@agenteschat/client/lib/sites";
import { githubRef } from "@agenteschat/live/github";
import { bodyTones } from "@agenteschat/ui/agent/engine";
import { GitHubMark } from "@/components/GitHubMark";
import { GithubActions } from "./GithubActions";
import { useGithubVisibility } from "./github-visibility";

type CardMessage = GithubPlace & { editedAt?: string | null; meta?: { suppressedPreviews?: unknown } };

import { Button, Icon } from "@agenteschat/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SiteIcon } from "@/components/browser/SiteIcon";
import { useOrgIfAny } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { ownOrigins } from "@/lib/public-origin";
import "../components/browser/browser.css";

/** The host of an address (`https://www.tiktok.com/@a` → `www.tiktok.com`), or null. */
const hostOf = (href: string) => /^https:\/\/([^/?#:@]+)/i.exec(href)?.[1]?.toLowerCase() ?? null;

/**
 * The cards of the links in a message's words (`previewLinks`: its first three https addresses, never one of this
 * server), each the page's own words as the server read them (`useLinkPreview`, ADR 0278): its site with its icon, its
 * title, a line or two of what it is and its picture. A link the server can't read, or one an agent made up, shows no
 * card (its words still link it).
 */
export function LinkPreviews({ body, message }: { body: string; message: CardMessage }) {
  // Only an https address has a card (`previewLinks`).
  return body.includes("https://") ? <Previews body={body} message={message} /> : null;
}

function Previews({ body, message }: { body: string; message: CardMessage }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string | null>(null);
  const suppressed = message.meta?.suppressedPreviews;
  const all = useMemo(
    () =>
      previewLinks(body, ownOrigins(), true).filter((href) => !Array.isArray(suppressed) || !suppressed.includes(href)),
    [body, suppressed],
  );
  const messageId = message.id;
  // The cards ask for their pages once the message comes near the screen, as a file's cover does: a conversation opens
  // with its last hundred messages, and asking for every link in them at once went past the server's limit. A GitHub
  // card also rests while it is away (`near`).
  const { near, ref } = useGithubVisibility();
  const [came, setCame] = useState(near);
  if (near && !came) setCame(true);
  const githubLinks = all.filter((href) => githubRef(href));
  const { links, compact, grouped } = cardLinks(all, expanded === messageId);
  if (links.length === 0) return null;
  return (
    <div className="link-previews" ref={ref}>
      {came &&
        links.map((href) => (
          <LinkPreviewCard
            key={messageId + href + (message.editedAt ?? "")}
            href={href}
            message={message}
            link={githubLinks.indexOf(href) + 1}
            near={near}
            compact={compact}
          />
        ))}
      {grouped && (
        <Button onClick={() => setExpanded(expanded === messageId ? null : messageId)}>
          {t(expanded === messageId ? "common.githubLess" : "common.showAllLinks")}
        </Button>
      )}
    </div>
  );
}

/** One link's card: nothing until the server has read the page, and nothing when it couldn't. */
function LinkPreviewCard({
  href,
  message,
  compact,
  link,
  near,
}: {
  link: number;
  near: boolean;
  href: string;
  message: CardMessage;
  compact: boolean;
}) {
  const orgId = useOrgIfAny()?.org.id ?? null;
  const { t } = useTranslation();
  const { id: messageId } = message;
  const editedAt = message.editedAt ?? undefined;
  const [details, show] = useState(false);
  const place = { id: message.id, channelId: message.channelId, threadId: message.threadId, link, revision: editedAt };
  const [hidden, hide] = useHiddenGithubLink(orgId, place);
  const [copied, setCopied] = useState(false);
  const preview = useLinkPreview(hidden ? null : orgId, href, messageId, editedAt, near);
  const refresh = useRefreshLinkPreview(orgId, href, messageId, editedAt);
  // Keyed by the picture it failed for: a card whose page changed its picture tries again.
  const [broken, setBroken] = useState<string | null>(null);
  const host = hostOf(href);
  if (hidden || !preview?.title || !host) return null;
  const github = githubSummary(href, preview.description);
  const small = !details && (compact || preview.compact);
  const site = github
    ? [github.heading, github.stateKey ? t(github.stateKey) : null, github.attentionKey ? t(github.attentionKey) : null]
        .filter(Boolean)
        .join(" · ")
    : preview.siteName || siteName(host);
  const description = github ? github.details : preview.description;
  const local = previewThumbnailPath(preview.image);
  const image = local !== broken ? local : null;
  return (
    <>
      <a className="link-preview ac-msgcard" href={href} target="_blank" rel="noopener noreferrer" title={href}>
        <span className="link-preview__words">
          <span className="link-preview__site ac-iconline">
            {github ? (
              github.kind === "pull" ? (
                <Icon name="gitPull" size={14} />
              ) : (
                <GitHubMark />
              )
            ) : (
              <SiteIcon host={host} />
            )}
            <span
              className="link-preview__site-name"
              data-state={github?.attention ?? github?.state}
              style={!github?.attention && github?.state === "merged" ? { color: bodyTones("violet")[2] } : undefined}
            >
              {site}
            </span>
          </span>
          <span className="link-preview__title">{preview.title}</span>
          {description && !small ? (
            <span className="link-preview__text" data-expanded={details}>
              {description}
            </span>
          ) : null}
        </span>
        {image ? (
          <img
            className="link-preview__thumb"
            src={image}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setBroken(image)}
          />
        ) : null}
      </a>
      {github && (
        <div className="github-links__actions">
          <Button variant="ghost" aria-expanded={details} onClick={() => show(!details)}>
            {t(details ? "common.githubLess" : "common.githubDetails")}
          </Button>
          {details && (
            <>
              <GithubActions
                href={href}
                place={place}
                personal={preview.personalGithub}
                tasks={preview.githubTasks}
                refresh={refresh}
              />
              <Button variant="ghost" onClick={() => void copyText(href, () => setCopied(true))}>
                {t(copied ? "common.copied" : "contextMenu.copyLink")}
              </Button>
              <Button variant="ghost" onClick={refresh}>
                {t("common.reload")}
              </Button>
              <Button variant="ghost" onClick={hide}>
                {t("common.hideLinkPreview")}
              </Button>
            </>
          )}
        </div>
      )}
    </>
  );
}
