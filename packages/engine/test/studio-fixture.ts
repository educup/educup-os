import { randomUUID } from "node:crypto";
import { decidePublication, releaseQueue, requestPublication } from "../src/studio/activation";
import { createProject, type Project, updateSettings } from "../src/studio/catalog";
import { editFiles, lifecycle, openDraft } from "../src/studio/drafts";
import { acceptDraft, approveDraft, reviewDraft } from "../src/studio/review";
import { addMember, setup } from "./fixtures";

export async function projectFixture(template: Project["template"] = "website") {
  const f = await setup();
  try {
    const { db, org, owner } = f;
    const orgId = org.id;
    const admin = { orgId, userId: owner.id };
    const member = async () => ({ orgId, userId: (await addMember(db, orgId, "member")).id });
    const editor = await member();
    const second = await member();
    const viewer = await member();
    const project: Project = {
      appId: randomUUID(),
      name: "Inventory",
      description: "Sample",
      category: "Tools",
      template,
      backend: "static",
      audience: "grants",
    };
    const { appId } = project;
    const original = await createProject(db, admin, project);
    const settings = {
      appId,
      expected: 1,
      name: project.name,
      category: project.category,
      description: project.description,
      review: true,
      automatic: false,
      budgetCents: 0,
      audience: "grants" as const,
      grants: [editor, second, viewer].map((a, i) => ({
        id: a.userId,
        kind: "user" as const,
        rights: i === 2 ? ["run" as const] : ["edit" as const, "run" as const],
      })),
    };
    await updateSettings(db, admin, settings);
    const open = async (actor = editor, title = "Draft") => {
      const draftId = randomUUID();
      const d = await openDraft(db, actor, { appId, draftId, title });
      return { actor, ref: { appId, draftId, expected: d.head } };
    };
    const edit = async (branch: Awaited<ReturnType<typeof open>>, path: string, content: string | null) => {
      const saved = await editFiles(db, branch.actor, {
        ...branch.ref,
        message: "Edit file",
        changes: [{ path, content }],
      });
      return { ...branch, ref: { ...branch.ref, expected: saved.head } };
    };
    const submit = async ({ ref, actor }: Awaited<ReturnType<typeof open>>) =>
      lifecycle(db, actor, { ...ref, state: "submit" });
    const review = async ({ ref }: Awaited<ReturnType<typeof open>>) => {
      const r = await reviewDraft(db, admin, ref);
      if (!("digest" in r) || !r.digest) throw new Error("Missing reviewed version");
      const decision = { ...ref, digest: r.digest, main: r.currentMain };
      await approveDraft(db, admin, decision);
      return decision;
    };
    const accept = async (branch: Awaited<ReturnType<typeof open>>) => {
      await submit(branch);
      const result = await acceptDraft(db, admin, await review(branch));
      if (result.state !== "accepted") throw new Error("Unexpected conflict");
      return result.version;
    };
    const publish = async (version: string, expected: string | null = null, target?: string) => {
      const p = { appId, expected, version, key: randomUUID(), target };
      const job = await requestPublication(db, admin, p);
      const q = await releaseQueue(db, admin, appId);
      const approval = q.jobs.find((j) => j.jobId === job.jobId)?.approval;
      if (!approval) throw new Error("Missing receipt");
      const response = await decidePublication(db, admin, appId, job.jobId, approval, true);
      if (!response.releaseId) throw new Error("Missing release");
      return response.releaseId;
    };
    return {
      ...f,
      orgId,
      admin,
      editor,
      second,
      viewer,
      appId,
      project,
      settings,
      original,
      member,
      open,
      edit,
      submit,
      review,
      accept,
      publish,
    };
  } catch (e) {
    await f.close();
    throw e;
  }
}
