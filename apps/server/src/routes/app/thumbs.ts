import { type ArtifactActor, type ArtifactDeps, type ArtifactView, storedFileOfArtifact } from "@agenteschat/engine";
import { apiError } from "../../http/errors";
import { imageFile } from "../../http/image-file";
import { THUMB_WIDTHS, thumbnail, thumbnailAhead } from "../../http/thumbnail";
import { type AppDeps, createAppRouter, requireSession } from "./context";

/** A version's stored bytes as the small pictures are made from them: what they are named by, and how they are read. */
async function pictureOf(
  artifacts: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  artifactId: string,
  version: number,
) {
  const file = await storedFileOfArtifact(artifacts, actor, orgId, artifactId, version);
  return {
    key: `${file.storageConfigId ?? "platform"}/${file.blobKey}`,
    read: async () => {
      const object = await (await artifacts.blobs.forConfig(orgId, file.storageConfigId)).get(file.blobKey);
      if (!object) throw new Error("The stored file is missing");
      return object.body;
    },
  };
}

/** A picture that was just uploaded: its small copies are made now, while the answer goes out (`thumbnailAhead`). */
export function smallAhead(
  artifacts: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  file: ArtifactView & { content: { kind: string; contentType?: string } },
) {
  if (!/^image\/(jpeg|png|webp)\b/.test(file.content.contentType ?? "")) return;
  void pictureOf(artifacts, actor, orgId, file.id, file.version)
    .then(({ key, read }) => thumbnailAhead(key, read))
    // Its first view makes them, and says what is wrong with it.
    .catch(() => {});
}

/**
 * A picture of the Drive made small for where it shows (`?w=480` a conversation's tile, `960` a lone picture on a
 * high-density screen, `96` a face), at the version asked: WebP, which a version never changes, so the browser keeps it
 * for good. A file that isn't such a picture answers 415, and the app shows it as before.
 */
export function thumbRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.get("/organizations/:orgId/artifacts/:artifactId/thumb", async (c) => {
    const width = THUMB_WIDTHS.find((w) => String(w) === c.req.query("w"));
    const version = Number(c.req.query("version"));
    if (!width || !Number.isSafeInteger(version) || version < 1) {
      return apiError(c, 400, "invalid_request", "Ask for a version and a width of 96, 480 or 960");
    }
    const artifacts = deps.extras?.artifacts;
    if (!artifacts) throw new Error("artifacts are not configured on this server");
    const actor = { type: "person" as const, userId: c.get("user").id };
    const { key, read } = await pictureOf(artifacts, actor, c.req.param("orgId"), c.req.param("artifactId"), version);
    const small = await thumbnail(key, width, read);
    if (!small) return apiError(c, 415, "artifact.no_thumbnail", "This file has no small picture");
    return imageFile({ body: small, contentType: "image/webp" });
  });
  return app;
}
