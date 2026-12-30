import type { TaskAgentsEditor } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { TASK_ACTIONS } from "@agenteschat/client/lib/task-delegation";
import {
  Button,
  Checkbox,
  Disclosure,
  Field,
  Locked,
  Row,
  SearchSelect,
  SettingNote,
  Stack,
  useUnsavedInDialog,
} from "@agenteschat/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";

/**
 * "Agent permissions" of a project shared as tasks (ADR 0325): one shared agent at a time, the private repositories it
 * works in and each change it may make there. Nothing is sent until Save, and another agent waits until this one's
 * choice is saved or discarded. An agent whose own switch is off says where it is turned on, and can still lose what
 * it has.
 */
export function TaskAgents({ orgId, editor: e }: { orgId: string; editor: TaskAgentsEditor }) {
  const { t } = useTranslation();
  useUnsavedInDialog(e.unsaved);
  return (
    <Stack gap={2}>
      <Disclosure open={e.open} onOpenChange={e.setOpen} summary={t("githubApp.taskAgents.heading")}>
        {e.open && (
          <Stack gap={4}>
            <p className="project-flow__note">{t("githubApp.taskAgents.intro")}</p>
            {e.error ? (
              <ErrorState error={e.error} onRetry={e.retry} />
            ) : !e.ready ? (
              <LoadingList count={2} />
            ) : e.agents.length === 0 ? (
              <p className="project-flow__note">{t("githubApp.taskAgents.none")}</p>
            ) : (
              <Permissions orgId={orgId} editor={e} />
            )}
          </Stack>
        )}
      </Disclosure>
      {!e.open && e.unsaved && <UnsavedNote />}
    </Stack>
  );
}

/** Said beside a fold closed over a choice too: what waits for it must have its reason in sight. */
export function UnsavedNote() {
  const { t } = useTranslation();
  return (
    <p role="status" className="project-flow__note">
      {t("githubApp.taskAgents.unsaved")}
    </p>
  );
}

function Permissions({ orgId, editor: e }: { orgId: string; editor: TaskAgentsEditor }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const { agent, outcome } = e;
  return (
    <>
      <Locked when={e.saving || e.revoking}>
        <Stack gap={4}>
          <Field label={t("githubApp.taskAgents.agent")} id={`${id}-agent`}>
            <SearchSelect
              value={agent?.id}
              placeholder={t("githubApp.taskAgents.pick")}
              disabled={!e.chooses}
              onValueChange={e.choose}
              options={e.agents.map((a) => ({
                value: a.id,
                label: a.name,
                leading: <AgentAvatar agentId={a.id} name={a.name} size="xs" />,
                description: [
                  t(a.access ? "githubApp.taskAgents.has" : "githubApp.taskAgents.hasNone"),
                  ...(a.enabled ? [] : [t("githubApp.taskAgents.off")]),
                ].join(" · "),
              }))}
              labels={{
                search: t("githubApp.taskAgents.search"),
                searchPlaceholder: t("githubApp.taskAgents.search"),
                list: t("githubApp.taskAgents.agent"),
              }}
            />
          </Field>
          {agent && !agent.enabled && (
            <SettingNote
              icon="info"
              action={
                <Button asChild size="sm">
                  <Link
                    to="/org/$orgId/agents/$agentId"
                    params={{ orgId, agentId: agent.id }}
                    search={{ tab: "access" }}
                  >
                    {t("githubApp.taskAgents.openAgent")}
                  </Link>
                </Button>
              }
            >
              {t("githubApp.taskAgents.offHow", {
                name: agent.name,
                setting: t("githubApp.taskAgents.switch"),
              })}
            </SettingNote>
          )}
          {agent?.enabled && e.paused && <SettingNote icon="pause">{t("githubApp.taskAgents.paused")}</SettingNote>}
          {agent && (agent.enabled || agent.access) && (
            <>
              {e.repositories.length === 0 ? (
                <p className="project-flow__note">{t("githubApp.taskAgents.noRepositories")}</p>
              ) : (
                <Checks label={t("githubApp.taskAgents.repositories")}>
                  {e.repositories.map((r) => (
                    <Check
                      key={r.id}
                      checked={e.hasRepository(r.id)}
                      disabled={!e.editable}
                      onChange={() => e.toggleRepository(r.id)}
                    >
                      {r.name}
                    </Check>
                  ))}
                </Checks>
              )}
              {e.repositories.length > 0 && (
                <Checks label={t("githubApp.taskAgents.actions")}>
                  {TASK_ACTIONS.map((action) => (
                    <Check
                      key={action}
                      checked={e.hasAction(action)}
                      disabled={!e.editable}
                      onChange={() => e.toggleAction(action)}
                    >
                      {t(`githubApp.taskAgents.action_${action}`)}
                    </Check>
                  ))}
                </Checks>
              )}
            </>
          )}
        </Stack>
      </Locked>
      {agent && outcome && (
        <p
          role={outcome.kind === "saved" || outcome.kind === "revoked" ? "status" : "alert"}
          className="project-flow__note"
        >
          {outcome.kind === "failed"
            ? errorText(t, outcome.error, i18n.language)
            : t(`githubApp.taskAgents.${outcome.kind}`, { name: agent.name })}
        </p>
      )}
      {e.incomplete ? (
        <p role="status" className="project-flow__note">
          {t("githubApp.taskAgents.incomplete")}
        </p>
      ) : (
        e.unsaved && <UnsavedNote />
      )}
      {agent && (agent.access || e.unsaved || e.gives) && (
        <Row gap={2} wrap justify="end">
          {e.unsaved ? (
            <Button type="button" variant="ghost" disabled={e.saving} onClick={e.discard}>
              {t("common.discard")}
            </Button>
          ) : (
            agent.access && (
              <Button type="button" variant="ghost" loading={e.revoking} disabled={!e.revokes} onClick={e.revoke}>
                {t("githubApp.taskAgents.revoke")}
              </Button>
            )
          )}
          {e.gives && (
            <Button type="button" variant="primary" loading={e.saving} disabled={!e.saves} onClick={e.save}>
              {t("githubApp.taskAgents.save")}
            </Button>
          )}
        </Row>
      )}
    </>
  );
}

function Checks({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <Stack gap={2} role="group" aria-labelledby={id}>
      <span className="project-flow__label" id={id}>
        {label}
      </span>
      <div className="project-flow__checks">{children}</div>
    </Stack>
  );
}

function Check({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="project-flow__check">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      {children}
    </label>
  );
}
