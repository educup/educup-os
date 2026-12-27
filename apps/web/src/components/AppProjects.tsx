import { type AppsList, useProjectDraft, useRoles } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Alert, Button, Card, CardHeader, Field, Input, Select, Textarea } from "@agenteschat/ui";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { CommandBlock } from "@/components/machine-bits";

type Catalog = NonNullable<AppsList["catalog"]>;
type Editor = ReturnType<typeof useProjectDraft>;

function NewProject({ orgId, editor: e }: { orgId: string; editor: Editor }) {
  const { t } = useTranslation();
  const roles = useRoles(orgId);
  return (
    <>
      <Field label={t("apps.projectName")} id="project-name">
        <Input value={e.name} maxLength={80} onChange={(v) => e.setName(v.target.value)} />
      </Field>
      <Field label={t("apps.projectTemplate")} id="project-template">
        <Select
          value={e.template}
          onValueChange={e.setTemplate}
          options={[
            { value: "website", label: t("apps.projectSite") },
            { value: "blank", label: t("apps.projectBlank") },
          ]}
        />
      </Field>
      <Field label={t("apps.projectRole")} id="project-role">
        <Select
          value={e.role || "private"}
          onValueChange={(id) => e.setRole(id === "private" ? "" : id)}
          options={[
            { value: "private", label: t("apps.projectPrivate") },
            ...(roles.data?.roles ?? [])
              .filter((r) => r.kind === "custom")
              .map((r) => ({ value: r.id, label: r.name })),
          ]}
        />
      </Field>
      <Button disabled={e.busy || !e.name.trim()} onClick={() => void e.create()}>
        {t("apps.projectCreate")}
      </Button>
    </>
  );
}

export function AppProjects({ catalog, endpoint }: { catalog: Catalog; endpoint: string }) {
  const { t } = useTranslation();
  const e = useProjectDraft(catalog.orgId);
  const d = e.draft;
  const { head, live } = e;
  if (!catalog.manage && !catalog.projects?.length) return null;
  return (
    <Card aria-labelledby="projects-title">
      <CardHeader id="projects-title" title={t("apps.projectTitle")} />
      {e.error != null && <Alert tone="danger">{errorText(t, e.error)}</Alert>}
      {d ? (
        <>
          <Field label={t("apps.projectRevision", { name: d.name, revision: d.revision })} id="draft-text">
            <Textarea disabled={e.busy} maxLength={16000} value={e.text} onChange={(v) => e.setText(v.target.value)} />
          </Field>
          <Alert tone="neutral">{t("apps.projectPreview")}</Alert>
          <p>{e.text}</p>
          <Button disabled={e.busy || !e.dirty} onClick={() => void e.save()}>
            {t("apps.projectSave")}
          </Button>
          <Button disabled={e.busy} onClick={e.close}>
            {e.dirty ? t("apps.projectDiscard") : t("common.close")}
          </Button>
          {!e.dirty && (
            <>
              {e.receipts
                .slice()
                .reverse()
                .map((r) => (
                  <Fragment key={r.sequence}>
                    <Alert tone="neutral">
                      {t("apps.releaseNotice", {
                        n: r.sequence,
                        status: t(`apps.release${r.state}`),
                        sha: r.commit.slice(0, 10),
                      })}
                    </Alert>
                    {d.publisher && r.state === "published" && r.sequence !== (live?.target ?? live?.sequence) && (
                      <Button disabled={e.busy} onClick={() => void e.release("rollback", r.sequence)}>
                        {t("apps.releaseRollback", { n: r.sequence })}
                      </Button>
                    )}
                  </Fragment>
                ))}
              {d.publisher && (
                <Button disabled={e.busy} onClick={() => void e.queue()}>
                  {t("apps.releaseQueue")}
                </Button>
              )}
              {head && (
                <>
                  <Button disabled={e.busy} onClick={() => void e.release("publish", head.sequence)}>
                    {t("apps.releasePublish", { n: head.revision })}
                  </Button>
                  <Button disabled={e.busy} onClick={() => void e.release("cancel", head.sequence)}>
                    {t("apps.releaseCancel", { n: head.revision })}
                  </Button>
                </>
              )}
              {live && (
                <Button disabled={e.busy} onClick={() => void e.release("download", live.sequence)}>
                  {t("apps.releaseGet")}
                </Button>
              )}
              {d.bundle && (
                <a download="project.bundle" href={`data:application/octet-stream;base64,${d.bundle}`}>
                  {t("apps.releaseGit")}
                </a>
              )}
            </>
          )}
          {!e.dirty && (
            <>
              {d.checkpoints.map((n) => (
                <Button key={n} disabled={e.busy} onClick={() => void e.restore(n)}>
                  {t("apps.projectRestore", { revision: n })}
                </Button>
              ))}
              <Button disabled={e.busy} onClick={() => void e.extra("export")}>
                {t("apps.projectExport")}
              </Button>
              {d.archive && (
                <a download="project.zip" href={`data:application/zip;base64,${d.archive}`}>
                  {t("apps.projectDownload")}
                </a>
              )}
              <Alert tone="neutral">{t("apps.projectAccess")}</Alert>
              <Button disabled={e.busy} onClick={() => void e.extra("issue")}>
                {t("apps.projectIssue")}
              </Button>
              <Button disabled={e.busy} onClick={() => void e.extra("revoke")}>
                {t("apps.projectRevoke")}
              </Button>
              {d.token && (
                <>
                  <CommandBlock command={endpoint} copied={t("apps.serverCopied")} />
                  <CommandBlock command={d.token} copied={t("apps.serverCopied")} />
                </>
              )}
            </>
          )}
        </>
      ) : (
        <>
          {catalog.projects?.map((p) => (
            <Button disabled={e.busy} key={p.id} onClick={() => void e.open(p.id)}>
              {p.name}
            </Button>
          ))}
          {catalog.manage && <NewProject orgId={catalog.orgId} editor={e} />}
        </>
      )}
    </Card>
  );
}
