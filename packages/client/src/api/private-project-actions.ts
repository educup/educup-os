import type { PrivatePage, PrivateWrite } from "@agenteschat/live/github";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { blank, choices, type Draft, type Field, proposal } from "../lib/private-project";
import type { ApiClient } from "./client";
import { refreshGithubCards, useGithubReader } from "./github-reader";

type Issues = ApiClient["issues"];
type Page = Parameters<NonNullable<Issues["privateProject"]>>[2];
type View = Awaited<ReturnType<NonNullable<Issues["privateProject"]>>>;
type Item = View["items"][number];
// Only the active foreground view owns a draft. A changing project, account, target,
// or permission discards it. No query key, mutation cache or offline queue sees the payload.
export function usePrivateActions(
  api: Issues,
  orgId: string,
  projectId: string,
  user: string | undefined,
  page: Page | undefined,
  live: View | undefined,
  owner: string | undefined,
  newId: () => string,
  text: (key: string) => string,
) {
  const scope = JSON.stringify([orgId, user, projectId, owner, page]);
  const [session, set] = useState<{ scope: string; item?: Item; draft?: Draft; move?: string }>();
  const [saving, save] = useState(false);
  const [outcome, report] = useState<{ scope: string; ok: boolean }>();
  const pending = useRef(false);
  const destinations = live?.destinations ?? [];
  const pageInfo: PrivatePage | undefined =
    page?.number && page.remoteProject && owner && live
      ? { ...page, number: page.number, remoteProject: page.remoteProject }
      : undefined;
  const active =
    session &&
    session.scope === scope &&
    pageInfo &&
    (session.item
      ? live?.items.some(
          (i) =>
            i.id === session.item?.id &&
            i.url === session.item.url &&
            i.title === session.item.title &&
            i.repository === session.item.repository &&
            i.editable === session.item.editable &&
            (i.editable || destinations.some((d) => d.name === i.repository)),
        )
      : destinations.length > 0 &&
        (!session.draft?.destination ||
          destinations.some(
            (r) => r.id === session.draft?.destination?.id && r.name === session.draft.destination.name,
          )))
      ? session
      : undefined;
  const item = active?.item;
  const read = useCallback(async () => {
    if (!item || !api.privateDetails || !page?.number || !page.remoteProject) return null;
    try {
      const result = await api.privateDetails(orgId, projectId, {
        ...page,
        ...(item.cursor ? { cursor: item.cursor } : {}),
        number: page.number,
        remoteProject: page.remoteProject,
        issueId: item.id,
        url: item.url,
      });
      if (
        result.issueId === item.id &&
        result.url === item.url &&
        result.repository === item.repository &&
        result.title === item.title
      )
        return result;
    } catch {}
    return { denied: true as const };
  }, [item, api, orgId, projectId, page]);
  const key = item ? JSON.stringify(["private-details", scope, item.id]) : "";
  const liveDetails = useGithubReader(orgId, user, key, read);
  const details = liveDetails && "issueId" in liveDetails ? liveDetails : undefined;
  useEffect(() => {
    if (!active?.move || !details || !item) return;
    const field = details.fields.find((f) => f.name === "Status" && f.type === "SINGLE_SELECT");
    const target = field?.options.find((o) => o.id === active.move);
    const before = field?.options.find((o) => o.id === field.value)?.name ?? null;
    if (!field || !target || !details.editable || before !== item.status || field.value === target.id) {
      set({ scope, item });
      report({ scope, ok: false });
      return;
    }
    set({ scope, item, draft: { ...blank, kind: "field", field, value: target.id, review: true, source: details } });
  }, [active, details, item, scope]);
  const prior = active?.draft;
  const draft =
    prior?.source &&
    (!details ||
      details.updatedAt !== prior.source.updatedAt ||
      details.editable !== true ||
      details.itemId !== prior.source.itemId ||
      details.repositoryId !== prior.source.repositoryId ||
      (details !== prior.source &&
        (JSON.stringify(details.fields) !== JSON.stringify(prior.source.fields) ||
          JSON.stringify(choices({ ...prior, source: details }, [])) !== JSON.stringify(choices(prior, [])))))
      ? undefined
      : prior;
  useEffect(() => {
    if (session && !active) set(undefined);
    else if (active && prior && !draft) set({ ...active, draft: undefined });
  }, [active, session, prior, draft]);
  const change = draft ? proposal(draft, destinations) : undefined;
  const options = draft ? choices(draft, destinations) : [];
  const none = text("githubApp.privateEmpty");
  const label = (d: Draft) =>
    d.kind === "title" ? text("githubApp.privateTitle") : (d.field?.name ?? text(`githubApp.private_${d.kind}`));
  const selectedText = (ids: string[]) =>
    options
      .filter((o) => ids.includes(o.id))
      .map((o) => o.name)
      .join("\n") || none;
  function describe(f: Field, value: Field["value"]) {
    return f.options.find((o) => o.id === value)?.name ?? (String(value ?? "") || none);
  }
  function preview() {
    if (!change || !draft) return [];
    const project = `https://github.com/orgs/${owner}/projects/${page?.number}`;
    const lines = [label(draft), project];
    if (change.kind === "create")
      return [...lines, `https://github.com/${change.repository}`, change.title, change.body || none];
    if (!item) return [];
    lines.push(item.url);
    if (change.kind === "comment") return [...lines, change.value];
    if (change.kind === "title" || change.kind === "body") return [...lines, change.value || none];
    if (change.kind === "field" && draft.field) return [...lines, describe(draft.field, change.value)];
    return [...lines, Array.isArray(change.value) ? selectedText(change.value) : none];
  }
  function patch(changes: Partial<Draft>) {
    if (active && draft && !pending.current) set({ ...active, draft: { ...draft, ...changes } });
  }
  async function submit() {
    if (
      !active ||
      !draft ||
      !change ||
      pending.current ||
      !api.privateWrite ||
      !pageInfo ||
      !onlineManager.isOnline() ||
      !focusManager.isFocused()
    )
      return;
    if (!draft.review) {
      patch({ review: true });
      return;
    }
    const base = {
      ...pageInfo,
      ...(item?.cursor ? { cursor: item.cursor } : {}),
      confirm: true as const,
      operationId: newId(),
    };
    const input: PrivateWrite | undefined =
      change.kind === "title"
        ? undefined
        : change.kind === "create"
          ? { ...base, change }
          : item
            ? { ...base, issueId: item.id, url: item.url, change }
            : undefined;
    if (!input && change.kind !== "title") return;
    pending.current = true;
    save(true);
    try {
      if (change.kind === "title" && item && api.updatePrivateProjectTitle) {
        await api.updatePrivateProjectTitle(orgId, projectId, {
          ...pageInfo,
          ...(item.cursor ? { cursor: item.cursor } : {}),
          issueId: item.id,
          url: item.url,
          expectedTitle: change.before,
          title: change.value,
          confirm: true,
        });
      } else if (input) await api.privateWrite(orgId, projectId, input);
      else return;
      report({ scope, ok: true });
    } catch {
      report({ scope, ok: false });
    } finally {
      pending.current = false;
      save(false);
      // Stay on the issue just changed, without its draft, so the next change starts from its details. The views
      // revalidate in the background: blanking them would drop this issue from the list and close its panel.
      set(active.item ? { scope, item: active.item } : undefined);
      refreshGithubCards(orgId, undefined, true);
    }
  }
  function start(d: Draft) {
    if (active && details?.editable && api.privateWrite) set({ ...active, draft: { ...d, source: details } });
  }
  const actions = details
    ? [
        ...(api.updatePrivateProjectTitle
          ? [
              {
                id: "title",
                label: text("githubApp.editPrivateTitle"),
                value: details.title,
                pick: () => start({ ...blank, kind: "title", value: details.title }),
              },
            ]
          : []),
        ...(["body", "labels", "assignees", "comment"] as const).map((kind) => ({
          id: kind,
          label: text(`githubApp.private_${kind}`),
          value:
            kind === "body"
              ? details.body
              : kind === "labels"
                ? details.labels.map((l) => l.name).join(", ")
                : kind === "assignees"
                  ? details.assignees.map((u) => `@${u.login}`).join(", ")
                  : "",
          pick: () =>
            start({
              ...blank,
              kind,
              value: kind === "body" ? details.body : "",
              selected: kind === "labels" || kind === "assignees" ? details[kind].map((v) => v.id) : [],
            }),
        })),
        ...details.fields.map((field) => ({
          id: field.id,
          label: field.name,
          value: describe(field, field.value),
          pick: () => start({ ...blank, kind: "field", field, value: String(field.value ?? "") }),
        })),
      ]
    : [];
  const choiceMode = draft?.kind === "labels" || draft?.kind === "assignees" || draft?.field?.type === "SINGLE_SELECT";
  const visibleOptions = options.filter((o) => o.name.toLowerCase().includes(draft?.filter.trim().toLowerCase() ?? ""));
  return {
    saving,
    active: !!active,
    itemId: item?.id,
    canCreate: !!pageInfo && !!api.privateWrite && destinations.length > 0,
    canRead: (row: Item) =>
      !!api.privateDetails && !!pageInfo && (!!row.editable || destinations.some((r) => r.name === row.repository)),
    outcome: page && outcome?.scope === scope ? outcome.ok : undefined,
    move: (item: Item, move: string) => {
      if (!pending.current) {
        report(undefined);
        set({ scope, item, move });
      }
    },
    open: (row?: Item) => {
      report(undefined);
      set(row ? { scope, item: row } : { scope, draft: { ...blank, kind: "create" } });
    },
    close: () => set(undefined),
    loading: !!item && !liveDetails,
    denied: !!liveDetails && "denied" in liveDetails,
    retry: () => refreshGithubCards(orgId, key),
    editable: !!details?.editable && !!api.privateWrite,
    actions,
    comments: details?.comments,
    older: details?.hasOlderComments,
    form: draft
      ? {
          label: label(draft),
          review: draft.review,
          preview: preview(),
          submit,
          valid: !!change,
          inputs: [
            ...(options.length > 10
              ? [
                  {
                    label: text("githubApp.findProject"),
                    value: draft.filter,
                    max: 256,
                    multi: false,
                    change: (filter: string) => patch({ filter, limit: 20 }),
                  },
                ]
              : []),
            ...(draft.kind === "create"
              ? [
                  {
                    label: text("githubApp.privateTitle"),
                    value: draft.title,
                    max: 256,
                    multi: false,
                    change: (title: string) => patch({ title }),
                  },
                ]
              : []),
            ...(!choiceMode
              ? [
                  {
                    label:
                      draft.kind === "create"
                        ? text("githubApp.private_body")
                        : label(draft) + (draft.field?.type === "DATE" ? " (YYYY-MM-DD)" : ""),
                    value: draft.value,
                    max: draft.kind === "title" ? 256 : draft.field ? 1024 : 65536,
                    multi: draft.kind !== "title" && (!draft.field || draft.field.type === "TEXT"),
                    change: (value: string) => patch({ value }),
                  },
                ]
              : []),
          ],
          more: visibleOptions.length > draft.limit ? () => patch({ limit: draft.limit + 20 }) : undefined,
          options: visibleOptions.slice(0, draft.limit).map((o) => ({
            ...o,
            checked: draft.field ? draft.value === o.id : draft.selected.includes(o.id),
            pick: () => {
              if (draft.kind === "create") patch({ destination: o, selected: [o.id] });
              else if (draft.field) patch({ value: draft.value === o.id ? "" : o.id });
              else
                patch({
                  selected: draft.selected.includes(o.id)
                    ? draft.selected.filter((id) => id !== o.id)
                    : [...draft.selected, o.id],
                });
            },
          })),
          back: () => {
            if (draft.review) patch({ review: false });
            else if (item) set({ scope, item });
            else set(undefined);
          },
        }
      : undefined,
  };
}
