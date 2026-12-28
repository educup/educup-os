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
import { useState } from "react";
import { Button } from "@/ui";
import { type Base, Browser, Choice, Field, Heading, Hint, join, Notice, navigate, Stack, useLabels } from "./common";

export function Build(p: Base & { catalog: Catalog; close: () => void }) {
  const { l, money } = useLabels();
  const { c, catalog, close } = p;
  const [mode, choose] = useState(catalog.canCreate ? "start" : "connectApp");
  const [target, setTarget] = useState("");
  const [project, set] = useState<Project>(() => ({
    appId: key(),
    name: "",
    description: "",
    category: l("general"),
    template: "utility",
    audience: "personal",
    framework: catalog.providers.defaultFramework,
    backend: "static",
  }));
  const [advanced, expand] = useState(false);
  const [draftId] = useState(key);
  const [setup, plan] = useState<Setup>(),
    [created, record] = useState<RecordApp>();
  const job = useJob(c);
  const link = mode === "connectApp";
  const save = () =>
    void job.run(async () => {
      if (link) {
        const { audience, name, category } = project;
        if (audience !== "personal" && audience !== "workspace") return;
        const { id } = await c.api.studioLink(c.orgId, { url: target.trim(), name, category, audience });
        close();
        navigate({ app: id });
        return;
      }
      if (!setup) {
        plan(await c.call<Setup>("plan", project));
        return;
      }
      const app = created ?? (await c.call<RecordApp>("create", project));
      record(app);
      const d = await c.call<Draft>("new-draft", {
        appId: app.appId,
        draftId,
        title: l("privateDraft"),
        base: app.head,
      });
      close();
      navigate({ app: d.appId, draft: d.draftId, view: "preview" });
    }, !!setup || link);
  return (
    <Stack>
      <Heading>{l("newApp")}</Heading>
      {setup ? (
        <>
          <Heading>{project.name}</Heading>
          <Hint>
            {join(
              l(project.audience),
              l(project.template),
              l(project.backend),
              setup.region,
              setup.repositoryOwner ?? l("localSource"),
            )}
          </Hint>
          <Hint>
            {join(
              l("upfront"),
              money(setup.creationCents),
              l("approvalRequired"),
              l(setup.requiresReview ? "yes" : "no"),
            )}
          </Hint>
          {setup.providers.isolatedDevelopment && (
            <Hint>
              {join(
                l("livePreview"),
                money(setup.providers.rates.sandbox),
                l("build"),
                money(setup.providers.rates.build),
              )}
            </Hint>
          )}
          {setup.providers.internalOnly && <Hint>{join(l("internalScope"), money(0))}</Hint>}
          {setup.requiresSpendApproval && (
            <Hint>
              {join(
                l("backendApproval"),
                setup.providers.managedData ? money(setup.providers.rates.backend) : l("unconfigured"),
              )}
            </Hint>
          )}
          {setup.hostingEstimateRequired && <Hint>{l("externalCosts")}</Hint>}
          <Hint>{l("createHelp")}</Hint>
        </>
      ) : (
        <>
          {catalog.manageLinks && catalog.canCreate && (
            <Choice
              title={l("select")}
              items={["start", "connectApp"]}
              value={mode}
              change={(v) => {
                choose(v);
                set({ ...project, audience: "personal" });
              }}
            />
          )}
          {catalog.repository && catalog.providers.github && <Browser target={{}} base={p} label={l("importApp")} />}
          <Field title={l("name")} value={project.name} change={(name) => set({ ...project, name })} limit={80} />
          <Field
            title={l("category")}
            value={project.category}
            change={(category) => set({ ...project, category })}
            limit={48}
          />
          <Choice<Audience>
            title={l("audience")}
            value={project.audience}
            items={link ? ["personal", "workspace"] : projectAudiences(catalog.providers.internalOnly)}
            change={(audience) => set({ ...project, audience })}
          />
          {link ? (
            <>
              <Hint>{l("urlHelp")}</Hint>
              <Field title={l("callback")} value={target} change={setTarget} limit={2048} />
            </>
          ) : (
            <>
              <Field
                title={l("purpose")}
                value={project.description}
                change={(description) => set({ ...project, description })}
                multi
                limit={1000}
              />
              <Button variant="text" label={l("advanced")} onPress={() => expand(!advanced)} />
              {advanced && (
                <>
                  <Choice<Backend>
                    title={l("backend")}
                    items={projectBackends(catalog.providers.internalOnly)}
                    value={project.backend}
                    change={(backend) => set({ ...project, backend })}
                  />
                  <Choice<Template>
                    title={l("template")}
                    value={project.template}
                    items={templates}
                    change={(template) => set({ ...project, template })}
                  />
                  <Choice<Project["framework"]>
                    title={l("framework")}
                    items={["static", "vite"]}
                    value={project.framework}
                    display={(f) => l(f === "static" ? "html" : "vite")}
                    change={(framework) => set({ ...project, framework })}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
      <Notice reason={job.error} />
      <Button
        variant="primary"
        disabled={
          job.busy || !project.name.trim() || !project.category.trim() || (link && !target.startsWith("https://"))
        }
        label={l(link ? "createLink" : setup ? (created ? "retry" : "create") : "plan")}
        onPress={save}
      />
      <Button
        variant="text"
        label={l(setup && !created ? "back" : "cancel")}
        disabled={job.busy}
        onPress={() => {
          if (setup && !created) {
            plan(undefined);
            return;
          }
          close();
        }}
      />
    </Stack>
  );
}
