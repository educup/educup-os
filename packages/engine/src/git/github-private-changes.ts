import type { PrivateChange, PrivateDetails } from "@agenteschat/live/github";

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("project.stale");
}
function sameIds(before: string[], current: string[]) {
  return (
    before.length === current.length &&
    new Set(before).size === before.length &&
    new Set(current).size === current.length &&
    current.every((id) => before.includes(id))
  );
}

// A new read can prove a resulting state, never the authorship of an identical comment.
export function matchesPrivateChange(current: PrivateDetails, before: PrivateDetails, change: PrivateChange) {
  if (
    !current.editable ||
    current.itemId !== before.itemId ||
    current.repositoryId !== before.repositoryId ||
    current.issueId !== before.issueId ||
    current.url !== before.url
  )
    return false;
  switch (change.kind) {
    case "comment":
      return false;
    case "field":
      return current.fields.some((f) => f.id === change.fieldId && f.value === change.value);
    case "body":
      return current.body === change.value;
    default:
      return sameIds(
        change.value,
        current[change.kind].map((x) => x.id),
      );
  }
}

/** Compare just the changed field. Never send a stale copy of the other fields. */
export function privateMutation(projectId: string, item: PrivateDetails, change: PrivateChange) {
  check(item.editable);
  const issueId = item.issueId;
  if (change.kind === "comment") {
    check(change.value.trim() && change.value.length <= 65536);
    return {
      query:
        "mutation PostPrivateComment($input:AddCommentInput!){addComment(input:$input){commentEdge{node{id url}}}}",
      input: { subjectId: issueId, body: change.value },
      verify: (data: Result) =>
        !!data.addComment?.commentEdge.node.id &&
        data.addComment.commentEdge.node.url.startsWith(item.url + "#issuecomment-"),
    };
  }
  if (change.kind === "field") {
    const field = item.fields.find((f) => f.id === change.fieldId);
    check(field && field.value === change.before && change.value !== change.before);
    const base = { projectId, itemId: item.itemId, fieldId: field.id };
    const value = change.value;
    if (value === null)
      return {
        query:
          "mutation ClearPrivateField($input:ClearProjectV2ItemFieldValueInput!){clearProjectV2ItemFieldValue(input:$input){projectV2Item{id}}}",
        input: base,
        verify: (data: Result) => data.clearProjectV2ItemFieldValue?.projectV2Item.id === item.itemId,
      };
    let mapped: Record<string, string | number>;
    switch (field.type) {
      case "NUMBER":
        check(typeof value === "number" && Number.isFinite(value));
        mapped = { number: value };
        break;
      case "SINGLE_SELECT":
        check(field.options.some((x) => x.id === value));
        mapped = { singleSelectOptionId: value };
        break;
      case "DATE":
        check(
          typeof value === "string" &&
            /^\d{4}-\d{2}-\d{2}$/.test(value) &&
            Number.isFinite(Date.parse(value)) &&
            new Date(value).toISOString().startsWith(value),
        );
        mapped = { date: value };
        break;
      case "TEXT":
        check(typeof value === "string" && value.length <= 1024);
        mapped = { text: value };
        break;
      default:
        throw Error("project.denied");
    }
    return {
      query:
        "mutation SetPrivateField($input:UpdateProjectV2ItemFieldValueInput!){updateProjectV2ItemFieldValue(input:$input){projectV2Item{id}}}",
      input: { ...base, value: mapped },
      verify: (data: Result) => data.updateProjectV2ItemFieldValue?.projectV2Item.id === item.itemId,
    };
  }
  let patch: { body: string } | { labelIds: string[] } | { assigneeIds: string[] };
  if (change.kind === "body") {
    check(change.before === item.body && change.value !== item.body && change.value.length <= 65536);
    patch = { body: change.value };
  } else {
    const selected = item[change.kind].map((x) => x.id);
    const choices = change.kind === "labels" ? item.availableLabels : item.assignableUsers;
    check(sameIds(change.before, selected) && !sameIds(change.value, selected));
    check(
      new Set(change.value).size === change.value.length &&
        change.value.every((id) => selected.includes(id) || choices.some((x) => x.id === id)),
    );
    patch = change.kind === "labels" ? { labelIds: change.value } : { assigneeIds: change.value };
  }
  return {
    query:
      "mutation UpdatePrivateIssue($input:UpdateIssueInput!){updateIssue(input:$input){issue{id url repository{id visibility}}}}",
    input: { id: issueId, ...patch },
    verify: (data: Result) => {
      const issue = data.updateIssue?.issue;
      return (
        issue?.id === issueId &&
        issue.url === item.url &&
        issue.repository.id === item.repositoryId &&
        issue.repository.visibility === "PRIVATE"
      );
    },
  };
}
type ItemResult = { projectV2Item: { id: string } };
export type Result = {
  updateIssue?: { issue: { id: string; url: string; repository: { id: string; visibility: string } } };
  addComment?: { commentEdge: { node: { id: string; url: string } } };
  updateProjectV2ItemFieldValue?: ItemResult;
  clearProjectV2ItemFieldValue?: ItemResult;
  createIssue?: { issue: { id: string; url: string; repository: { id: string; visibility: string } } };
  addProjectV2ItemById?: { item: { project: { id: string; public: boolean }; content: { id: string } } };
};
