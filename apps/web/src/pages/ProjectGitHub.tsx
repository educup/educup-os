import { type ProjectSync, SYNC_SHAPES } from "@agenteschat/client/lib/project-sync";
import { Button, Popover } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GitHubMark } from "@/components/GitHubMark";

/**
 * How the project on screen stands with GitHub, before the projects' chip: GitHub's mark with the state in its corner,
 * said in full by its name and its tip. A press opens the state, which way it syncs, the repositories and, for who may
 * change them, the settings. Who may connect projects has its room there with none on screen too (`keepsRoom`), so
 * choosing one moves nothing.
 */
export function ProjectGitHub({
  sync,
  keepsRoom,
  onSettings,
}: {
  /** Null: no project on screen, or nothing of it for this person. */
  sync: ProjectSync | null;
  keepsRoom: boolean;
  onSettings?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!sync) return keepsRoom && <span className="project-github" />;
  const { state, repositories } = sync;
  const says = sync.says.map((word) => t(word));
  const name = ["GitHub", ...says, ...repositories].join(" · ");
  return (
    <span className="project-github">
      <Popover
        label="GitHub"
        side="bottom"
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button size="sm" iconOnly aria-label={name} title={name}>
            <span className="project-github__mark" data-state={state}>
              <GitHubMark size={16} className="project-github__logo" />
              {state !== "loading" && (
                <svg className="project-github__state" width="14" height="14" viewBox="0 0 12 12" aria-hidden="true">
                  <circle cx="6" cy="6" r="5" fill="currentColor" />
                  <path
                    d={SYNC_SHAPES[state]}
                    fill="none"
                    stroke="var(--raised)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </span>
          </Button>
        }
      >
        <div className="project-github__card">
          <strong>GitHub</strong>
          <span role="status">{says.join(" · ")}</span>
          {repositories.length > 0 && (
            <ul>
              {repositories.map((repository) => (
                <li key={repository}>{repository}</li>
              ))}
            </ul>
          )}
          {onSettings && (
            <Button
              size="sm"
              wrap
              onClick={() => {
                setOpen(false);
                onSettings();
              }}
            >
              {t("githubApp.setup.settings")}
            </Button>
          )}
        </div>
      </Popover>
    </span>
  );
}
