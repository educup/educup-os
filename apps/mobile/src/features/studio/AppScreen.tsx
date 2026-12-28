import { useAuthConfig } from "@agenteschat/client";
import {
  type Address,
  allowed,
  type Catalog,
  canManage,
  type Draft,
  type Filter,
  filters,
  panelsFor,
  publicationProgress,
  type RecordApp,
  useJob,
  useStudio,
  useStudioQuery,
} from "@agenteschat/client/lib/studio-data";
import { useIsFocused } from "expo-router";
import { useDeferredValue, useState } from "react";
import { serverUrl } from "@/lib/server";
import { Button, GroupedList, GroupedRow } from "@/ui";
import { openOwnPage } from "../links/own-page";
import { SettingsPage } from "../settings/parts";
import { useMeId, useOrgId } from "../shared/hooks";
import { Approve } from "./Approve";
import { Build } from "./Build";
import {
  type AppPage,
  type Base,
  Browser,
  Choice,
  Field,
  Heading,
  Hint,
  join,
  Notice,
  navigate,
  Pages,
  ShareLink,
  Stack,
  State,
  short,
  useLabels,
} from "./common";
import { DraftList } from "./Drafts";
import { Execute } from "./Execute";
import { Activity, Releases } from "./Releases";
import { Browse, Changes } from "./Source";

export function AppScreen({ address }: { address: Address }) {
  const orgId = useOrgId(),
    userId = useMeId() ?? "";
  const c = useStudio(orgId, userId);
  const { l } = useLabels();
  const config = useAuthConfig();
  const origin = config.data?.publicUrl ?? serverUrl();
  const props = { c, address, origin };
  const active = useIsFocused();
  return (
    <SettingsPage title={l("title")} keyboard onRefresh={c.refresh}>
      {!config.data || config.isError ? (
        <State query={config} />
      ) : !config.data.workspaceApps ? (
        <Hint>{l("disabled")}</Hint>
      ) : !userId || !active ? null : address.app ? (
        <Single key={orgId + userId + address.app} {...props} id={address.app} />
      ) : (
        <Library key={orgId + userId} {...props} />
      )}
    </SettingsPage>
  );
}
function Library(base: Base) {
  const { c, address } = base;
  const { l } = useLabels();
  const [find, set] = useState(""),
    [offset, page] = useState(0),
    [creating, show] = useState(false);
  const query = useDeferredValue(find.trim());
  const [filter, choose] = useState<Filter>(address.filter ?? "all");
  const result = useStudioQuery<Catalog>(c, "catalog", { query, filter, offset, limit: 30 });
  const data = result.data;
  if (creating && data && !result.isError) return <Build {...base} catalog={data} close={() => show(false)} />;
  return (
    <Stack>
      <Field
        title={l("find")}
        value={find}
        limit={96}
        change={(v) => {
          page(0);
          set(v);
        }}
      />
      <Choice<Filter>
        title={l("filter")}
        items={[...filters, "pinned"]}
        value={filter}
        change={(v) => {
          choose(v);
          page(0);
        }}
      />
      {!data || result.isError ? (
        <State query={result} />
      ) : (
        <>
          {(data.canCreate || data.manageLinks) && (
            <Button variant="primary" label={l("newApp")} onPress={() => show(true)} />
          )}
          {!data.items.length ? (
            <Hint>{l("nothing")}</Hint>
          ) : (
            <GroupedList>
              {data.items.map((app) => (
                <GroupedRow
                  key={app.appId}
                  icon={app.favorite ? "star" : "apps"}
                  label={app.name}
                  sub={join(
                    app.category,
                    l(app.audience),
                    app.kind === "link" ? l("link") : !app.releaseId && l("notPublished"),
                  )}
                  labelLines={3}
                  chevron
                  onPress={() =>
                    navigate({
                      app: app.appId,
                      filter,
                      view: filter === "manage" && canManage(app) ? "overview" : undefined,
                    })
                  }
                />
              ))}
            </GroupedList>
          )}
          <Pages offset={offset} next={data.next} set={page} step={30} />
          {data.manageLinks && <Browser base={base} target={{}} label={l("policy")} />}
        </>
      )}
    </Stack>
  );
}
function Single(base: Base & { id: string }) {
  const { c, id, address } = base;
  const { l } = useLabels();
  const query = useStudioQuery<Catalog>(c, "catalog", { appId: id }, { poll: 45000 });
  const job = useJob(c);
  if (query.isError || !query.data) return <State query={query} />;
  const catalog = query.data,
    app = catalog.items[0];
  if (!app) return <Hint>{l("missing")}</Hint>;
  const prefer = (field: "pinned" | "favorite") =>
    void job.run(() => c.call("prefer", { appId: id, [field]: !app[field] }));
  const preferences = (
    <Stack>
      <GroupedList>
        <GroupedRow
          label={l(app.favorite ? "unfavorite" : "favorite")}
          toggle={!!app.favorite}
          disabled={job.busy}
          onPress={() => prefer("favorite")}
        />
        <GroupedRow
          label={l(app.pinned ? "unpin" : "pin")}
          toggle={!!app.pinned}
          disabled={job.busy}
          onPress={() => prefer("pinned")}
        />
      </GroupedList>
      <Notice reason={job.error} />
      <ShareLink base={base} target={{ app: id }} />
    </Stack>
  );
  if (app.kind === "link")
    return (
      <Stack>
        <Heading>{app.name}</Heading>
        <Hint>{l("siteHint")}</Hint>
        <Hint>{app.url}</Hint>
        <Button
          variant="primary"
          label={l("open")}
          onPress={() =>
            void job.run(async () => {
              if (app.url?.startsWith("https://")) {
                openOwnPage(app.url);
                await c.call("prefer", { appId: id, opened: true });
              }
            })
          }
        />
        {preferences}
      </Stack>
    );
  if ((!address.view || address.view === "run") && app.releaseId && allowed(app, "run")) {
    return (
      <Stack>
        <Execute {...base} app={app} catalog={catalog} />
        <GroupedList>
          {canManage(app) && (
            <GroupedRow label={l("manage")} chevron onPress={() => navigate({ app: id, view: "overview" })} />
          )}
          <GroupedRow label={l("receipts")} chevron onPress={() => navigate({ app: id, view: "tools" })} />
        </GroupedList>
        {preferences}
      </Stack>
    );
  }
  if (!canManage(app) && !(address.view === "tools" && allowed(app, "run")))
    return <Hint>{l(app.releaseId ? "missing" : "notPublished")}</Hint>;
  return <Manage {...base} catalog={catalog} item={app} />;
}
function Manage(base: Base & { catalog: Catalog; item: RecordApp }) {
  const { c, address, item } = base;
  const appId = item.appId;
  const { l } = useLabels();
  const details = useStudioQuery<RecordApp>(c, "context", { appId }, { poll: 25000 });
  const rows = useStudioQuery<Draft[]>(c, "drafts", { appId }, { enabled: allowed(item, "source"), poll: 15000 });
  const app = details.data;
  if (!app || details.isError) return <State query={details} />;
  const drafts = rows.isError ? [] : (rows.data ?? []),
    draft = drafts.find((x) => x.draftId === address.draft);
  const available = canManage(app) ? panelsFor(app) : ["tools" as const];
  const view = address.view && address.view !== "run" && available.includes(address.view) ? address.view : "overview";
  const props: AppPage = {
    ...base,
    app,
    drafts,
    draft,
    select: (view, options) => navigate({ app: appId, draft: address.draft, view, ...options }),
  };
  const { select } = props;
  const step = !address.draft || draft ? publicationProgress(app, c.userId, draft) : undefined;
  const missing = !!address.draft && !draft && ["preview", "code", "changes"].includes(view);
  return (
    <Stack>
      <Heading>{app.name}</Heading>
      <Hint>
        {join(
          l(app.audience),
          draft?.title,
          step ? l(step.stage) : l(app.releaseId ? "production" : "notPublished"),
          short(draft?.head ?? app.head),
        )}
      </Hint>
      {step && "target" in step && (
        <>
          {step.hint && <Hint>{l(step.hint)}</Hint>}
          {view !== step.target && <Button variant="text" label={l(step.label)} onPress={() => select(step.target)} />}
        </>
      )}
      <Choice title={l("manageApp")} items={available} value={view} change={(v) => select(v)} />
      {missing ? (
        rows.isPending ? (
          <Hint>{l("loading")}</Hint>
        ) : (
          <Hint>{l("missing")}</Hint>
        )
      ) : view === "overview" ? (
        <>
          {!!app.description && <Hint>{app.description}</Hint>}
          {app.releaseId && allowed(app, "run") && (
            <Button variant="primary" label={l("open")} onPress={() => navigate({ app: appId })} />
          )}
          <GroupedList>
            {available
              .filter((p) => p !== "overview")
              .map((p) => (
                <GroupedRow key={p} label={l(p)} chevron onPress={() => select(p)} />
              ))}
          </GroupedList>
          {allowed(app, "source") &&
            (rows.isPending || rows.isError ? <State query={rows} /> : <DraftList {...props} />)}
        </>
      ) : view === "preview" ? (
        draft ? (
          <Execute {...props} />
        ) : (
          <DraftList {...props} />
        )
      ) : view === "code" ? (
        <Browse {...props} />
      ) : view === "changes" ? (
        <Changes {...props} />
      ) : view === "versions" ? (
        <Releases {...props} />
      ) : view === "logs" ? (
        <Activity {...props} />
      ) : view === "tools" ? (
        <>
          {app.releaseId && allowed(app, "run") && <Approve app={app} c={c} />}
          <Browser target={address} base={base} label={l("tools")} />
        </>
      ) : (
        <Browser target={address} base={base} label={l(view)} />
      )}
      <ShareLink base={base} target={address} />
    </Stack>
  );
}
