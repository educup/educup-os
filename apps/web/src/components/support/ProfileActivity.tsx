import { type ProfileProps, useProfileActivity } from "@agenteschat/client/lib/support-profile";
import type { Contact } from "@agenteschat/client/lib/support-types";
import { Button, Icon } from "@agenteschat/ui";
import { Alert, Choice, Stack, useAction, useLabels } from "./common";

export function ProfileActivity(props: ProfileProps & { data: Contact }) {
  const { l, time, message } = useLabels();
  const view = useProfileActivity(props, props.data, l);
  const { run, error, busy } = useAction();
  if (!view.source) return null;
  const { remove, source } = view;
  const title = view.choices.length > 1 ? l("profileTimeline") : source.label;
  return (
    <section className="sd-stack" aria-label={title}>
      <Button
        className="sd-tool-row"
        size="sm"
        variant="bare"
        aria-expanded={view.open}
        onClick={() => view.toggle(!view.open)}
      >
        <strong>{title}</strong>
        <Icon name={view.open ? "chevronDown" : "chevronRight"} size={14} />
      </Button>
      {view.open && (
        <Stack>
          {view.choices.length > 1 && (
            <Choice
              label={l("profileSource")}
              value={source.value}
              items={view.choices}
              change={view.choose}
              disabled={busy}
            />
          )}
          {view.error ? <Alert value={message(view.error)} /> : null}
          <Alert value={error} />
          {!view.error && !view.entries.length && (
            <small role="status">{view.loading ? l("loading") : view.empty}</small>
          )}
          {view.entries.map((v) => (
            <div key={v.id} className="sd-card sd-stack">
              <small>{time(v.at)}</small>
              {"role" in v ? (
                <>
                  <strong>{l("profileMergedHere")}</strong>
                  <span>
                    {l(v.role === "lead" ? "contactLead" : "contactUser")} · <code>{v.id}</code>
                  </span>
                </>
              ) : (
                <>
                  {v.author && <strong>{v.author}</strong>}
                  <p className="sd-copy">{v.body || l("empty")}</p>
                  {v.truncated && <small>{l("profileClipped")}</small>}
                  {remove && v.body && !v.truncated && (
                    <div className="sd-bar">
                      <Button
                        size="sm"
                        variant="link"
                        disabled={busy || view.loading}
                        aria-label={[l("reviewProfileDelete"), v.author, time(v.at)].filter(Boolean).join(" · ")}
                        onClick={() => void run(() => remove(v.id))}
                      >
                        {l("reviewProfileDelete")}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
          <div className="sd-load-more">
            <Button size="sm" icon="refresh" variant="ghost" disabled={busy || view.loading} onClick={view.refresh}>
              {l(view.error ? "retry" : "refresh")}
            </Button>
            {view.more && (
              <Button variant="ghost" size="sm" disabled={busy || view.loading} onClick={view.more}>
                {l("profileMore")}
              </Button>
            )}
          </div>
        </Stack>
      )}
    </section>
  );
}
