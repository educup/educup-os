import { useRoles } from "@agenteschat/client";
import { panelTitle } from "@agenteschat/client/lib/support-presentation";
import { type Admin, canSave, newGrant, newInterface, panelBindings } from "@agenteschat/client/lib/support-setup";
import type { ConnectorTool, Interface, ToolSpec } from "@agenteschat/client/lib/support-types";
import { Button, Disclosure } from "@agenteschat/ui";
import { useState } from "react";
import {
  Alert,
  Bar,
  Check,
  Choice,
  choiceOf,
  Line,
  named,
  Options,
  options,
  Stack,
  useAction,
  useLabels,
} from "./common";

export function Interfaces({ admin: a }: { admin: Admin }) {
  const { l, message } = useLabels();
  const { catalog, panel, edit } = a;
  const refresh = (
    <Button size="sm" loading={catalog.isFetching} onClick={() => void catalog.refetch()}>
      {l(catalog.isError ? "retry" : "refresh")}
    </Button>
  );
  if (catalog.isError)
    return (
      <Stack>
        <Alert value={message(catalog.error)} />
        <Bar>{refresh}</Bar>
      </Stack>
    );
  if (!catalog.data) return <small role="status">{l("loading")}</small>;
  if (panel) return <Editor key={panel.connectorId + ":" + (panel.id ?? "")} admin={a} panel={panel} />;
  return (
    <Stack>
      {catalog.data.sources.length > 0 && <p>{l("reviewPanel")}</p>}
      {catalog.data.installed.map((p) => (
        <div className="sd-card" key={p.id}>
          <strong>
            {panelTitle(l, p.name)} · {l(p.enabled ? "enabledStatus" : "disabled")}
          </strong>
          <small>
            {p.options.entry} · {p.options.tools.length} {l("tools")}
          </small>
          <Bar>
            <Button size="sm" onClick={() => edit(p)}>
              {l("edit")}
            </Button>
          </Bar>
        </div>
      ))}
      {catalog.data.sources.length ? (
        <Bar>
          <Button onClick={() => edit(newInterface())}>{l("newPanel")}</Button>
        </Bar>
      ) : (
        <section className="sd-card" aria-label={l("newPanel")}>
          <strong>{l("newPanel")}</strong>
          <p>{l("noPanelService")}</p>
          <Bar>{refresh}</Bar>
        </section>
      )}
    </Stack>
  );
}
function Editor({ admin: a, panel: p }: { admin: Admin; panel: Interface }) {
  const { l, message } = useLabels();
  const { connector, edit, catalog } = a;
  const { busy, error, run } = useAction();
  const [filter, search] = useState("");
  const [field, setField] = useState("");
  const config = p.options;
  const patch = (values: Partial<Interface>) => edit({ ...p, ...values });
  const change = (v: Partial<Interface["options"]>) => patch({ options: { ...config, ...v } });
  const tools = connector.isError ? [] : (connector.data?.tools ?? []);
  const entries = tools.filter((t) => t.app && t.read && t.uri);
  const main = entries.find((t) => t.name === config.entry);
  const candidates = main ? tools.filter((t) => t.app && (!t.uri || main.uri === t.uri)) : entries;
  const assign = (tool: ConnectorTool, grant?: ToolSpec) => {
    const kept = config.tools.filter((v) => v.name !== tool.name);
    change({ tools: grant ? [...kept, grant] : kept });
  };
  const roleList = named(useRoles(a.orgId).data?.roles ?? []);
  return (
    <Stack>
      <Bar>
        <Button size="sm" onClick={() => edit(undefined)}>
          {l("back")}
        </Button>
        <h2>{panelTitle(l, p.name) || l("newPanel")}</h2>
      </Bar>
      <Choice
        label={l("server")}
        value={p.connectorId}
        items={[choiceOf(l("select")), ...named(catalog.data?.sources ?? [])]}
        disabled={!!p.id}
        change={(id) => edit(newInterface(id))}
      />
      <Line label={l("name")} value={p.name} change={(name) => patch({ name })} limit={180} />
      <Check title={l("enabledStatus")} checked={p.enabled} change={(enabled) => patch({ enabled })} />
      {p.connectorId &&
        (connector.isError ? (
          <Alert value={message(connector.error)} />
        ) : connector.isPending ? (
          <p>{l("loading")}</p>
        ) : (
          <>
            <Choice
              label={l("entry")}
              value={config.entry}
              items={[choiceOf(l("select")), ...entries.map((t) => ({ label: t.name, value: t.name }))]}
              change={(entry) => {
                const tool = entries.find((t) => t.name === entry);
                change({ entry, tools: tool ? [newGrant(tool)] : [] });
              }}
            />
            {main && <code>{main.uri}</code>}
            {!entries.length && <p>{l("noPanelEntry")}</p>}
            <Line type="search" label={l("tools")} value={filter} change={search} />
            {candidates
              .filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()))
              .map((t) => {
                const grant = config.tools.find((g) => g.name === t.name);
                const update = (values: Partial<ToolSpec>) => {
                  if (grant) assign(t, { ...grant, ...values });
                };
                return (
                  <div className="sd-card" key={t.name}>
                    <Check
                      title={t.name}
                      hint={t.label}
                      checked={!!grant}
                      disabled={!main || t.name === main.name}
                      change={(on) => assign(t, on ? newGrant(t) : undefined)}
                    />
                    <small>
                      {l(t.read ? "readTool" : "writeTool")} · {l("assistant")} · {l(t.model ? "yes" : "no")}
                    </small>
                    {grant && (
                      <>
                        {grant.mode === "review" && (
                          <Line
                            label={l("actionLabel")}
                            value={grant.label ?? ""}
                            change={(label) => update({ label: label || undefined })}
                            limit={180}
                          />
                        )}
                        {t.fields.map((k) => (
                          <Choice
                            key={k}
                            label={k + (t.required.includes(k) ? " *" : "")}
                            items={[choiceOf(l("none")), ...options(panelBindings, l)]}
                            value={grant.input[k] ?? ""}
                            change={(v) => {
                              const input = { ...grant.input };
                              if (v) input[k] = v;
                              else delete input[k];
                              update({ input });
                            }}
                          />
                        ))}
                        <Options
                          label={l("roles")}
                          items={roleList}
                          value={grant.roles}
                          change={(roles) => update({ roles })}
                        />
                        {grant.mode === "review" && (
                          <>
                            <p>{l("reviewerHint")}</p>
                            <Options
                              label={l("reviewers")}
                              items={roleList}
                              value={grant.reviewers}
                              change={(reviewers) => update({ reviewers })}
                            />
                          </>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            <h3>{l("outputs")}</h3>
            <Bar>
              {config.fields.map((name) => (
                <Button
                  size="sm"
                  key={name}
                  onClick={() => change({ fields: config.fields.filter((v) => v !== name) })}
                >
                  {name} · {l("remove")}
                </Button>
              ))}
            </Bar>
            <Line label={l("key")} value={field} change={setField} limit={80} />
            <Button
              size="sm"
              disabled={!field.trim() || config.fields.includes(field.trim()) || config.fields.length >= 80}
              onClick={() => {
                change({ fields: [...config.fields, field.trim()] });
                setField("");
              }}
            >
              {l("add")}
            </Button>
            <Check title={l("allowText")} checked={config.allowText} change={(allowText) => change({ allowText })} />
            <Disclosure summary={l("layout")}>
              <Choice
                label={l("loading")}
                value={config.load}
                items={options(["manual", "onOpen"], l)}
                change={(v) => change({ load: v === "onOpen" ? "onOpen" : "manual" })}
              />
              <Check title={l("collapsed")} checked={config.collapsed} change={(collapsed) => change({ collapsed })} />
              <Line
                label={l("order")}
                type="number"
                value={String(config.order)}
                change={(v) => change({ order: Number(v) })}
              />
              <Line
                label={l("height")}
                type="number"
                value={String(config.height)}
                change={(v) => change({ height: Number(v) })}
              />
            </Disclosure>
            <p>{l("reviewPanel")}</p>
            <div className="sd-footer">
              <Button variant="primary" disabled={!canSave(p, tools)} loading={busy} onClick={() => void run(a.save)}>
                {l("save")}
              </Button>
            </div>
          </>
        ))}
      <Alert value={error} />
    </Stack>
  );
}
