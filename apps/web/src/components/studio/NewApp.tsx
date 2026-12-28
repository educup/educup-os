import {
  type Audience,
  type Backend,
  type Catalog,
  type Draft,
  key,
  type Project,
  projectAudiences,
  projectBackends,
  type RecordApp,
  type Setup,
  type Template,
  templates,
  useJob,
} from "@agenteschat/client/lib/studio-data";
import { Button, Disclosure } from "@agenteschat/ui";
import { useState } from "react";
import { Alert, Bar, Card, type Home, Line, Modal, Pick, Raw, useLabels, ValueList } from "./common";

type Mode = "start" | "importApp" | "connectApp";
type Target = { installationId: string; repository: string; branch: string };
type Inspection = {
  gitSha: string;
  confirmation: string;
  stack: string;
  lockfiles: string[];
  workflows: string[];
  warnings: string[];
  environment: string[];
  migrations: string[];
  build?: string;
  output?: string;
};
export function ProjectFields({
  value,
  update,
  internalOnly,
  link = false,
}: {
  value: Pick<Project, "name" | "description" | "category" | "audience">;
  update: (changes: Partial<Pick<Project, "name" | "description" | "category" | "audience">>) => void;
  internalOnly?: boolean;
  link?: boolean;
}) {
  const { l } = useLabels();
  return (
    <>
      <div className="wsapp-columns">
        <Line label={l("name")} value={value.name} change={(name) => update({ name })} limit={link ? 80 : 96} />
        <Line
          label={l("category")}
          value={value.category}
          change={(category) => update({ category })}
          limit={link ? 48 : 96}
        />
      </div>
      {!link && (
        <Line
          label={l("purpose")}
          value={value.description}
          change={(description) => update({ description })}
          lines={2}
        />
      )}
      <Pick<Audience>
        label={l("audience")}
        value={value.audience}
        items={link ? ["personal", "workspace"] : projectAudiences(internalOnly)}
        change={(audience) => update({ audience })}
      />
    </>
  );
}
export function Configured({ catalog }: { catalog: Catalog }) {
  const { l } = useLabels();
  const p = catalog.providers;
  return (
    <ValueList
      items={[
        [l("repository"), catalog.repository?.owner ?? l("localSource")],
        [l("livePreview"), l(p.isolatedDevelopment ? "available" : "unconfigured")],
        !p.internalOnly && [l("managed"), l(p.managedData ? "available" : "unconfigured")],
        !p.internalOnly && [l("domains"), l(p.deployments ? "available" : "unconfigured")],
      ]}
    />
  );
}
export function RepoSelect({
  home,
  target,
  set,
  inspection,
  review,
}: {
  home: Home;
  target: Target;
  set: (value: Target) => void;
  inspection?: Inspection;
  review: (data: Inspection) => void;
}) {
  const { l } = useLabels();
  const job = useJob(home.c);
  const owner = home.catalog.repository?.owner ?? "";
  return (
    <Card title={l("importApp")}>
      <small>{l("importHint")}</small>
      <div className="wsapp-columns">
        <Line
          label={l("repository")}
          value={target.repository}
          change={(repository) => set({ ...target, repository })}
          limit={156}
          placeholder={owner + "/app"}
        />
        <Line label={l("branch")} value={target.branch} change={(branch) => set({ ...target, branch })} limit={180} />
      </div>
      {inspection ? (
        <>
          <ValueList
            items={[
              ["Git", inspection.gitSha],
              [l("framework"), inspection.stack],
              [l("files"), inspection.lockfiles.join(", ") || "—"],
              [l("environment"), inspection.environment.join(", ") || "—"],
              [l("changes"), inspection.migrations.join(", ") || "—"],
              [l("configure"), [inspection.build, inspection.output].filter(Boolean).join(" → ") || "—"],
            ]}
          />
          {inspection.warnings.length > 0 && (
            <div className="wsapp-warn">
              {l("warnings")}
              <Raw value={inspection.warnings} />
            </div>
          )}
        </>
      ) : (
        <Bar end>
          <Button
            variant="default"
            disabled={!target.repository.includes("/") || !target.branch || job.busy}
            onClick={() => void job.run(async () => review(await home.c.call("repository-inspect", target)), false)}
          >
            {l("inspect")}
          </Button>
        </Bar>
      )}
      <Alert value={job.error} />
    </Card>
  );
}
export default function NewApp(home: Home & { close: () => void }) {
  const { c, catalog, go, close } = home;
  const { l, money } = useLabels();
  const job = useJob(c);
  const choices: Mode[] = [
    ...(catalog.canCreate ? ["start" as const] : []),
    ...(catalog.canCreate && catalog.repository && catalog.providers.github ? ["importApp" as const] : []),
    ...(catalog.manageLinks ? ["connectApp" as const] : []),
  ];
  const [mode, modeTo] = useState<Mode>(choices[0] ?? "start");
  const [setup, plan] = useState<Setup>();
  const [id] = useState(() => ({ appId: key(), draftId: key() }));
  const [project, set] = useState<Project>(() => ({
    name: "",
    description: "",
    category: l("general"),
    appId: id.appId,
    template: "utility",
    audience: "personal",
    framework: catalog.providers.defaultFramework,
    backend: "static",
  }));
  const [advanced, expand] = useState(false);
  const [overrideTemplate, override] = useState(false);
  const update = (patch: Partial<Project>) =>
    set((old) => {
      const next = { ...old, ...patch };
      if (!overrideTemplate)
        next.template =
          next.audience === "public"
            ? "website"
            : next.audience === "hybrid"
              ? "portal"
              : next.backend !== "static"
                ? "crud"
                : next.audience === "personal"
                  ? "utility"
                  : "dashboard";
      return next;
    });
  const [url, newUrl] = useState("");
  const [repo, target] = useState<Target>({
    installationId: catalog.repository?.installationId ?? "",
    repository: (catalog.repository?.owner ?? "") + "/",
    branch: "main",
  });
  const [inspection, inspected] = useState<Inspection>();
  const [connected, connect] = useState(true);
  const [created, record] = useState<RecordApp>();
  const link = mode === "connectApp",
    importing = mode === "importApp";
  const valid =
    project.name.trim() &&
    project.category.trim() &&
    (link ? url.trim().startsWith("https://") : !importing || inspection);
  const submit = () =>
    void job.run(async () => {
      if (link) {
        const { name, category, audience } = project;
        if (audience !== "workspace" && audience !== "personal") return;
        const { id } = await c.api.studioLink(c.orgId, { name, category, audience, url: url.trim() });
        close();
        go({ app: id });
        return;
      }
      if (!setup) {
        plan(await c.call<Setup>("plan", project));
        return;
      }
      const createdApp =
        created ??
        (importing
          ? await c.call<RecordApp>("repository-import", {
              ...repo,
              mode: connected ? "link" : "import",
              project,
              confirmation: inspection?.confirmation,
            })
          : await c.call<RecordApp>("create", project));
      record(createdApp);
      const result = await c.call<Draft>("new-draft", {
        appId: id.appId,
        draftId: id.draftId,
        title: l("privateDraft"),
        base: createdApp.head,
      });
      close();
      go({ app: id.appId, draft: result.draftId, view: "preview" });
    }, !!setup || link);
  return (
    <Modal
      title={l("newApp")}
      busy={job.busy}
      close={close}
      actions={
        <>
          {setup && !created && (
            <Button
              variant="ghost"
              disabled={job.busy}
              onClick={() => {
                plan(undefined);
                job.reset();
              }}
            >
              {l("back")}
            </Button>
          )}
          <Button disabled={!valid || job.busy} onClick={submit}>
            {l(link ? "createLink" : setup ? (created ? "retry" : "create") : "plan")}
          </Button>
        </>
      }
    >
      {setup ? (
        <>
          <Card title={project.name}>
            <p>{project.description}</p>
            <ValueList
              items={[
                [l("audience"), l(project.audience)],
                !importing && [l("template"), l(project.template)],
                [
                  l("repository"),
                  importing ? repo.repository + " / " + repo.branch : (setup.repositoryOwner ?? l("localSource")),
                ],
                [l("backend"), l(project.backend)],
                [l("region"), setup.region],
                [l("upfront"), money(setup.creationCents)],
                [l("approvalRequired"), l(setup.requiresReview ? "yes" : "no")],
                [
                  l("livePreview"),
                  setup.providers.isolatedDevelopment ? money(setup.providers.rates.sandbox) : l("unconfigured"),
                ],
                [l("publish"), money(setup.providers.internalOnly ? 0 : setup.providers.rates.deploy)],
                setup.requiresSpendApproval && [
                  l("managed"),
                  setup.providers.managedData ? money(setup.providers.rates.backend) : l("unconfigured"),
                ],
              ]}
            />
            {setup.requiresSpendApproval && <p>{l("backendApproval")}</p>}
            {setup.hostingEstimateRequired && <p>{l("externalCosts")}</p>}
          </Card>
          <p>{l("createHelp")}</p>
        </>
      ) : (
        <>
          {choices.length > 1 && (
            <Pick<Mode>
              label={l("start")}
              items={choices}
              value={mode}
              change={(v) => {
                modeTo(v);
                job.reset();
                if (v === "connectApp")
                  update({
                    audience: "personal",
                    category: project.category.slice(0, 48),
                    name: project.name.slice(0, 80),
                  });
              }}
            />
          )}
          {importing && (
            <>
              <RepoSelect
                home={home}
                target={repo}
                set={(v) => {
                  target(v);
                  inspected(undefined);
                }}
                inspection={inspection}
                review={(v) => {
                  inspected(v);
                  update({
                    name: project.name || repo.repository.split("/")[1] || "",
                    framework: v.stack === "vite" ? "vite" : "static",
                    template: "blank",
                  });
                  override(true);
                }}
              />
              <Pick
                label={l("repository")}
                items={["maintain", "snapshot"]}
                value={connected ? "maintain" : "snapshot"}
                change={(v) => connect(v === "maintain")}
              />
            </>
          )}
          <ProjectFields value={project} update={update} link={link} internalOnly={catalog.providers.internalOnly} />
          {link ? (
            <>
              <Line label="URL" type="url" value={url} change={newUrl} limit={2048} placeholder="https://" />
              <p>{l("urlHelp")}</p>
            </>
          ) : (
            <Disclosure summary={l("advanced")} open={advanced} onOpenChange={expand}>
              <Pick<Backend>
                label={l("backend")}
                items={projectBackends(catalog.providers.internalOnly)}
                value={project.backend}
                change={(backend) => update({ backend })}
              />
              {!importing && (
                <div className="wsapp-columns">
                  <Pick<Template>
                    label={l("template")}
                    items={templates}
                    value={project.template}
                    change={(template) => {
                      override(true);
                      set({ ...project, template });
                    }}
                  />
                  <Pick<"static" | "vite">
                    label={l("framework")}
                    items={[{ value: "static", label: l("html") }, "vite"]}
                    value={project.framework}
                    change={(framework) => update({ framework })}
                  />
                </div>
              )}
              {project.framework === "vite" && !catalog.providers.isolatedDevelopment && (
                <div className="wsapp-warn">
                  {l("livePreview")} · {l("unconfigured")}
                </div>
              )}
            </Disclosure>
          )}
        </>
      )}
      <Alert value={job.error} />
    </Modal>
  );
}
