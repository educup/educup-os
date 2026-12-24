import { useMutation, useQueryClient } from "@tanstack/react-query";
import { runBulk } from "../lib/bulk-issues";
import { type BulkWrite, putBack } from "../lib/issue-bulk";
import { applyEdits, type Before, editWhere } from "../lib/optimistic";
import { useApi } from "./context";
import { keys } from "./keys";
import { issuePatched } from "./queries";
import type { Issue } from "./types";

/**
 * Several tasks changed or deleted together: all of them at once on screen, a few requests at a time, and the lists
 * read again once, when the last change under way is over. It answers with the ones that failed, already as they were.
 * One change waits for the one before it (`scope`), so an undo never overtakes what it undoes.
 */
export function useIssuesBulk(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const mutationKey = keys.issuesBulk(orgId);
  return useMutation({
    mutationKey,
    scope: { id: mutationKey.join(" ") },
    // Who asked says what failed, for all of them in one line.
    meta: { silent: true },
    mutationFn: async (writes: BulkWrite[]) => {
      const { failed } = await runBulk(writes, ({ id, patch }) =>
        patch ? api.issues.update(orgId, id, patch) : api.issues.delete(orgId, id),
      );
      return failed.map(({ item, error }) => ({ id: item.id, error }));
    },
    onMutate: async (writes): Promise<Before> => {
      // A read under way would bring the tasks back as they were.
      const tasks = { queryKey: keys.issues(orgId), predicate: isTasks };
      if (qc.isFetching(tasks) > 0) await qc.cancelQueries(tasks);
      const next = new Map(
        writes.map((w) => {
          const patched = w.patch && !w.shown ? issuePatched(qc, orgId, w.patch) : null;
          return [w.id, (i: Issue) => (w.patch ? (patched?.(i) ?? { ...i, ...w.shown }) : null)] as const;
        }),
      );
      const change = (i: Issue) => {
        const to = next.get(i.id);
        return to ? to(i) : i;
      };
      return applyEdits(qc, [
        editWhere<Issue[]>(tasks.queryKey, isList, (list) => list.flatMap((i) => change(i) ?? [])),
        editWhere<Issue>(tasks.queryKey, isOne, (i) => change(i) ?? i),
      ]);
    },
    onSuccess: (failed, _writes, before) => {
      const ids = new Set(failed.map((f) => f.id));
      if (ids.size === 0) return;
      for (const [key, was] of before) {
        const now = qc.getQueryData(key);
        if (Array.isArray(was) && Array.isArray(now)) qc.setQueryData(key, putBack(now, was, ids));
        else if (ids.has((was as Issue).id)) qc.setQueryData(key, was);
      }
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey }) > 1) return;
      void qc.invalidateQueries({ queryKey: keys.issues(orgId) });
      void qc.invalidateQueries({ queryKey: keys.calendar(orgId) });
    },
  });
}

const isList = (q: { queryKey: readonly unknown[] }) => q.queryKey[3] === "list";
const isOne = (q: { queryKey: readonly unknown[] }) => q.queryKey[3] === "one";
const isTasks = (q: { queryKey: readonly unknown[]; state: { data: unknown } }) =>
  (isList(q) || isOne(q)) && q.state.data !== undefined;
