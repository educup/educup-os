import { expect, test } from "bun:test";
import { blank, choices, type Draft, proposal } from "@agenteschat/client/lib/private-project";

const source = {
  issueId: "i",
  itemId: "p",
  repositoryId: "r",
  repository: "team/repo",
  title: "T",
  body: "Old",
  url: "https://github.com/team/repo/issues/1",
  updatedAt: "now",
  editable: true,
  labels: [],
  availableLabels: [],
  assignees: [{ id: "u", login: "former" }],
  assignableUsers: [{ id: "v", login: "current" }],
  fields: [],
  comments: [],
  hasOlderComments: false,
};
test("the phone cannot redirect a reviewed draft after a repository change", () => {
  const destination = { name: "team/empty", id: "R" };
  const d: Draft = { ...blank, kind: "create", title: " One ", value: "Body", destination, review: true };
  expect(proposal(d, [destination])).toEqual({
    kind: "create",
    repository: "team/empty",
    repositoryId: "R",
    title: "One",
    body: "Body",
  });
  expect(proposal(d, [])).toBeUndefined();
  expect(proposal(d, [{ ...destination, id: "S" }])).toBeUndefined();
  expect(proposal(d, [{ ...destination, name: "another/repo" }])).toBeUndefined();
});
test("the phone preserves previous assignees and submits one exact field, including clear and zero", () => {
  const d: Draft = { ...blank, kind: "assignees", source, selected: ["v", "u"] };
  expect(choices(d, [])).toEqual([
    { id: "u", name: "@former" },
    { id: "v", name: "@current" },
  ]);
  expect(proposal(d, [])).toEqual({ kind: "assignees", before: ["u"], value: ["v", "u"] });
  expect(proposal({ ...d, source: { ...source, editable: false } }, [])).toBeUndefined();
  const field: Draft = {
    ...blank,
    kind: "field",
    source,
    field: { id: "n", name: "Cost", type: "NUMBER", options: [], value: 4 },
  };
  expect(proposal(field, [])).toEqual({ kind: "field", fieldId: "n", before: 4, value: null });
  expect(proposal({ ...field, value: "0" }, [])).toEqual({ kind: "field", fieldId: "n", before: 4, value: 0 });
  for (const value of [" ", "Infinity", "4", "0x10"]) expect(proposal({ ...field, value }, [])).toBeUndefined();
  const text: Draft = {
    ...field,
    field: { id: "t", name: "Memo", type: "TEXT", options: [], value: "x" },
    value: " exact ",
  };
  expect(proposal(text, [])).toEqual({ kind: "field", fieldId: "t", before: "x", value: " exact " });
});
