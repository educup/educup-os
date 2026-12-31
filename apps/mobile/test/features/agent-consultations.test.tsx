import { expect, test } from "bun:test";
import { ApiError, type ConsultationSelection } from "@agenteschat/client";
import { press, show, words } from "../render";

const { AgentConsultationsSheet } = await import("../../src/features/settings/AgentConsultationsSheet");
const agent = { name: "Helper", handle: "helper", id: "external-helper" };
test("the phone edits each direction without sending the other list's draft early", async () => {
  const writes: ConsultationSelection[] = [];
  await show(<AgentConsultationsSheet agent={agent} onClose={() => {}} />, {
    width: 320,
    server: (api) => {
      api.externalAgents.setConsultations = async (org, id, input) => {
        writes.push(input);
        return { ...(await api.externalAgents.consultations(org, id)), ...input, revision: "saved" };
      };
    },
  });
  expect(words()).toContain("Who can @helper ask?");
  await press(/Dev/);
  await press(/Receive/);
  expect(words()).toContain("Who can ask @helper?");
  await press(/Operations/);
  expect(writes).toEqual([]);
  await press("Save");
  expect(writes).toEqual([{ revision: null, canAsk: ["agent-dev"], canBeAskedBy: ["agent-ops"] }]);
});

test("an Android operator reloads a concurrent change without overwriting it", async () => {
  const { Platform } = await import("react-native");
  const previous = Platform.OS;
  let writes = 0;
  try {
    Object.assign(Platform, { OS: "android" });
    await show(<AgentConsultationsSheet agent={agent} onClose={() => {}} />, {
      width: 360,
      server: (api) => {
        const read = api.externalAgents.consultations;
        api.externalAgents.consultations = async (...args) => ({
          ...(await read(...args)),
          canAsk: writes ? ["agent-ops"] : [],
          revision: writes ? "reloaded" : null,
        });
        api.externalAgents.setConsultations = async () => {
          writes++;
          throw new ApiError(409, "conflict", "Changed");
        };
      },
    });
    await press(/Dev/);
    await press("Save");
    expect(words()).toContain("These permissions changed elsewhere");
    await press("Reload permissions");
    expect(words()).not.toContain("These permissions changed elsewhere");
    expect(writes).toBe(1);
  } finally {
    Object.assign(Platform, { OS: previous });
  }
});

test("the first explicit save can block private consultations in both directions", async () => {
  const writes: ConsultationSelection[] = [];
  await show(<AgentConsultationsSheet agent={agent} onClose={() => {}} />, {
    width: 360,
    server: (api) => {
      const save = api.externalAgents.setConsultations;
      api.externalAgents.setConsultations = async (org, id, input) => {
        writes.push(input);
        return save(org, id, input);
      };
    },
  });
  expect(words()).toContain("Leave both lists empty to block them.");
  expect(writes).toHaveLength(0);
  await press("Save");
  expect(writes).toEqual([{ revision: null, canAsk: [], canBeAskedBy: [] }]);
});
