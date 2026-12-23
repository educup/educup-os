import {
  type ArtifactActor,
  type ArtifactDeps,
  type ArtifactView,
  isStill,
  stillKey,
  storedFileOfArtifact,
  storedFilesOfArtifacts,
} from "@agenteschat/engine";
import { apiError } from "../../http/errors";
import { imageFile } from "../../http/image-file";
import { THUMB_WIDTHS, thumbnail, thumbnailAhead } from "../../http/thumbnail";
import { together } from "../../http/together";
import { type AppDeps, createAppRouter, requireSession } from "./context";

type StoredFile = Awaited<ReturnType<typeof storedFileOfArtifact>>;

/** A version's stored bytes as the small pictures are made from them: what they are named by, and how they are read. */
const pictureOf = (artifacts: ArtifactDeps, orgId: string, file: StoredFile) => ({
  key: `${file.storageConfigId ?? "platform"}/${file.blobKey}`,
  read: async () => {
    const object = await (await artifacts.blobs.forConfig(orgId, file.storageConfigId)).get(file.blobKey);
    if (!object) throw new Error("The stored file is missing");
    return object.body;
  },
});

/** A picture that was just uploaded: its small copies are made now, while the answer goes out (`thumbnailAhead`). */
export function smallAhead(
  artifacts: ArtifactDeps,
  actor: ArtifactActor,
  orgId: string,
  file: ArtifactView & { content: { kind: string; contentType?: string } },
) {
  if (!/^image\/(jpeg|png|webp)\b/.test(file.content.contentType ?? "")) return;
  void storedFileOfArtifact(artifacts, actor, orgId, file.id, file.version)
    .then((stored) => {
      const { key, read } = pictureOf(artifacts, orgId, stored);
      return thumbnailAhead(key, read);
    })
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
  const engine = () => {
    const artifacts = deps.extras?.artifacts;
    if (!artifacts) throw new Error("artifacts are not configured on this server");
    return artifacts;
  };
  /** Whether each of a grid's pictures may be seen, and where it is: one read for those that ask together. */
  const stored = together<{ id: string; version: number }, StoredFile | Error>();
  app.get("/organizations/:orgId/artifacts/:artifactId/thumb", async (c) => {
    const width = THUMB_WIDTHS.find((w) => String(w) === c.req.query("w"));
    const version = Number(c.req.query("version"));
    if (!width || !Number.isSafeInteger(version) || version < 1) {
      return apiError(c, 400, "invalid_request", "Ask for a version and a width of 96, 480 or 960");
    }
    const orgId = c.req.param("orgId");
    const userId = c.get("user").id;
    const asked = { id: c.req.param("artifactId"), version };
    const file = await stored(`${orgId}/${userId}`, asked, (refs) =>
      storedFilesOfArtifacts(engine(), userId, orgId, refs),
    );
    if (file instanceof Error) throw file;
    const { key, read } = pictureOf(engine(), orgId, file);
    const small = await thumbnail(key, width, read);
    if (!small) return apiError(c, 415, "artifact.no_thumbnail", "This file has no small picture");
    return imageFile({ body: small, contentType: "image/webp" });
  });
  // A video's still (`setVideoStills`), for who may read the video: asked with the grid's pictures, checked with them.
  app.get("/organizations/:orgId/artifacts/:artifactId/still", async (c) => {
    const of = c.req.query("of");
    const version = Number(c.req.query("version"));
    if (!isStill(of) || !Number.isSafeInteger(version) || version < 1) {
      return apiError(c, 400, "invalid_request", "Ask for a version and `of` start or cover");
    }
    const orgId = c.req.param("orgId");
    const userId = c.get("user").id;
    const asked = { id: c.req.param("artifactId"), version };
    const file = await stored(`${orgId}/${userId}`, asked, (refs) =>
      storedFilesOfArtifacts(engine(), userId, orgId, refs),
    );
    if (file instanceof Error) throw file;
    const none = () => apiError(c, 404, "artifact.no_still", "This video has no such still");
    if (!file.video?.[of]) return none();
    const store = await engine().blobs.forConfig(orgId, file.storageConfigId);
    const object = await store.get(stillKey(file.blobKey, of));
    return object ? imageFile({ body: object.body, contentType: "image/webp" }) : none();
  });
  return app;
}
