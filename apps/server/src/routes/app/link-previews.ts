import {
  changeGitHubPreviews,
  createLinkPreviews,
  getMembership,
  getMessageFor,
  githubCardPreferences,
  githubCardsEnabled,
  githubPreviewStatus,
  githubTaskMatches,
  LINK_PREVIEW_LIMITS,
  mayPreviewLink,
  previewScope,
  privateGitHubPreview,
  publicGitHubReads,
  publishOrgEvent,
  publishUserEvent,
  requireChannelAccess,
  requirePersonalCardRead,
  revokeGitHubPreview,
} from "@agenteschat/engine";
import { githubRef } from "@agenteschat/live/github";
import { createRoute, z } from "@hono/zod-openapi";
import { etagMatches } from "../../http/byte-range";
import { apiError, errorResponse } from "../../http/errors";
import { githubAppOf } from "../github-app";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

/**
 * Previews one person's apps may ask for: every link of the conversations they scroll through, never a script using
 * this server to read pages for it.
 */
export const LINK_PREVIEWS_PER_PERSON = { limit: 120, windowMs: 60_000 };
/** The most links one request asks for, and how long it waits for sites this server hasn't read yet. */
const LINKS_AT_ONCE = 50;
const LINKS_WAIT_MS = 300;

const LinkPreview = z
  .object({
    compact: z.boolean().optional(),
    githubTasks: z
      .array(
        z.object({
          number: z.number(),
          title: z.string(),
          status: z.enum(["todo", "in_progress", "in_review", "done", "canceled"]),
          project: z.string().nullable(),
        }),
      )
      .optional(),
    url: z.string().openapi({ description: "The address asked for." }),
    title: z.string().nullable().openapi({ description: "The page's own title (outside text)." }),
    description: z.string().nullable().openapi({ description: "Outside text." }),
    siteName: z.string().nullable().openapi({ description: "`og:site_name`, or the oEmbed provider's name." }),
    image: z.string().nullable().openapi({ description: "A thumbnail path on this server, or null." }),
    thumbnailPending: z
      .literal(true)
      .optional()
      .openapi({ description: "The thumbnail queue is busy. Retry shortly." }),
    icon: z.string().nullable().openapi({ description: "Reserved for older clients. Always null." }),
  })
  .openapi("LinkPreview");

const readers = new WeakMap<AppDeps, ReturnType<typeof publicGitHubReads>>();
function publicReader(deps: AppDeps) {
  let reader = readers.get(deps);
  if (!reader) {
    reader = publicGitHubReads(
      { fetch: deps.extras?.http ?? fetch, apiUrl: "https://api.github.com" },
      undefined,
      deps.db,
    );
    readers.set(deps, reader);
  }
  return reader;
}
// The caller must first verify this reader can see the task containing this exact link.
export async function githubDevelopment(deps: AppDeps, orgId: string, userId: string, url: string) {
  if (!deps.config.LINK_PREVIEWS || !githubRef(url) || !(await githubCardsEnabled(deps.db, orgId, userId))) return null;
  const result = await publicReader(deps)(
    { orgId, connection: "public", viewer: userId, grantVersion: "anonymous" },
    url,
  );
  if (result) return result;
  const clientId = githubAppOf(deps)?.clientId;
  if (!clientId) return null;
  return privateGitHubPreview(
    deps.db,
    deps.adapters.keyWrapper,
    {
      apiUrl: "https://api.github.com",
      fetch: deps.extras?.http ?? fetch,
      clientSecret: githubAppOf(deps)?.clientSecret,
    },
    clientId,
    orgId,
    userId,
    url,
  ).catch(() => null);
}

/**
 * Link previews (ADR 0278): what a page says about itself, read by this server for an address in a message that no
 * agent made up (`mayPreviewLink`), so the reader's app never opens the page to show its card. One cache for the
 * process (`createLinkPreviews`).
 */
export function linkPreviewRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const github = publicReader(deps);
  async function extras(orgId: string, userId: string, url: string, privateRead = false) {
    const opts = await githubCardPreferences(deps.db, orgId, userId);
    if (!opts.enabled || opts.mode === "off" || (privateRead && !opts.privateEnabled)) return null;
    return { compact: opts.mode === "compact", githubTasks: await githubTaskMatches(deps.db, orgId, userId, url) };
  }
  const web = { http: deps.extras?.http, resolveHost: deps.extras?.resolveHost };
  const previews = createLinkPreviews({ ...web, proxyImages: true });
  // A public discussion can become private. Keep the same outbound guard but
  // never reuse yesterday's Open Graph text or its thumbnail after a permissions change.
  async function discussion(orgId: string, url: string) {
    const page = await createLinkPreviews(web).preview(orgId, url);
    return page?.title
      ? {
          url,
          title: page.title,
          description: page.description,
          siteName: page.siteName ?? "GitHub",
          image: null,
          icon: null,
        }
      : null;
  }

  type PreviewAnswer = { preview: z.infer<typeof LinkPreview> | null };
  /** A link's card for a member of the workspace; `limited`: this person asked for too many. */
  async function previewFor(
    orgId: string,
    userId: string,
    url: string,
    messageId: string | undefined,
    may = (id: string, link: string) => mayPreviewLink(deps.db, userId, orgId, id, link),
  ): Promise<PreviewAnswer | "limited"> {
    if (!deps.config.LINK_PREVIEWS) return { preview: null };
    if (!(await deps.adapters.rateLimiter.consume(`link-previews:${userId}`, LINK_PREVIEWS_PER_PERSON)).allowed)
      return "limited";
    // An app from before `messageId` gets no card: only a message's own link is ever read.
    const allowed = messageId ? await may(messageId, url) : false;
    if (!allowed || !messageId) return { preview: null };
    const ref = githubRef(url);
    if (ref && !(await githubCardsEnabled(deps.db, orgId, userId))) return { preview: null };
    const preview = ref
      ? await github({ orgId, connection: "public", viewer: userId, grantVersion: "anonymous" }, url, () =>
          discussion(orgId, url),
        )
      : await previews.preview(orgId, url);
    if (preview?.image)
      preview.image = `/api/app/organizations/${orgId}/link-preview-thumbnail/${messageId}/${preview.image}`;
    if (!preview || !ref) return { preview };
    const extra = await extras(orgId, userId, url);
    return {
      preview:
        extra && (await mayPreviewLink(deps.db, userId, orgId, messageId, url)) ? { ...preview, ...extra } : null,
    };
  }

  const status = async (orgId: string, userId: string) => {
    const result = await githubPreviewStatus(deps.db, orgId, userId, githubAppOf(deps)?.clientId);
    return deps.config.LINK_PREVIEWS ? result : { ...result, enabled: false };
  };
  app.get("/organizations/:orgId/github-preview", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const params = OrgParams.safeParse(c.req.param());
    if (!params.success) return apiError(c, 400, "invalid_request", "Invalid organization");
    return c.json(await status(params.data.orgId, c.get("user").id));
  });
  app.patch("/organizations/:orgId/github-preview", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const params = OrgParams.safeParse(c.req.param());
    const input = z
      .object({
        enabled: z.boolean().optional(),
        privateEnabled: z.boolean().optional(),
        privateSyncEnabled: z.boolean().optional(),
        privateAgentsEnabled: z.boolean().optional(),
        mode: z.enum(["off", "compact", "auto"]).optional(),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success || !params.success) return apiError(c, 400, "invalid_request", "Invalid GitHub card settings");
    const userId = c.get("user").id;
    await changeGitHubPreviews(deps.db, params.data.orgId, userId, input.data);
    const orgId = params.data.orgId;
    if (
      input.data.enabled !== undefined ||
      input.data.privateEnabled !== undefined ||
      input.data.privateSyncEnabled !== undefined ||
      input.data.privateAgentsEnabled !== undefined
    )
      await publishOrgEvent(deps.adapters.pubsub, { type: "org.broadcast", orgId, event: { type: "github.access" } });
    else await publishUserEvent(deps.adapters.pubsub, orgId, userId, { type: "github.access" });
    return c.json(await status(orgId, userId));
  });
  app.delete("/organizations/:orgId/github-preview", async (c) => {
    if (!OrgParams.safeParse(c.req.param()).success) return apiError(c, 400, "invalid_request", "Invalid organization");
    await revokeGitHubPreview(deps.db, c.req.param("orgId"), c.get("user").id);
    await publishUserEvent(deps.adapters.pubsub, c.req.param("orgId"), c.get("user").id, { type: "github.access" });
    return c.body(null, 204);
  });
  // A bookmark is a pointer, not authorization to read a message or a replacement at the same position.
  app.post("/organizations/:orgId/github-preview/bookmark", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const orgId = c.req.param("orgId");
    const userId = c.get("user").id;
    const input = z
      .object({
        messageId: z.uuid(),
        channelId: z.uuid(),
        threadId: z.uuid().nullable(),
        revision: z.iso.datetime().optional(),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success || !OrgParams.safeParse(c.req.param()).success) return c.json({ current: false });
    const { messageId, channelId, threadId, revision } = input.data;
    await requireChannelAccess(deps.db, userId, orgId, channelId, { fresh: true });
    const row = await getMessageFor(deps.db, orgId, messageId, userId);
    if (!row || row.deletedAt || row.channelId !== channelId || row.threadId !== threadId)
      return c.json({ current: false });
    await requirePersonalCardRead(deps.db, orgId, row, userId);
    return c.json({ current: row.editedAt?.toISOString() === revision });
  });
  app.post("/organizations/:orgId/github-preview", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const orgId = c.req.param("orgId"),
      userId = c.get("user").id;
    const input = z
      .object({ messageId: z.uuid(), url: z.string().max(2048) })
      .safeParse(await c.req.json().catch(() => null));
    const clientId = githubAppOf(deps)?.clientId;
    if (
      !deps.config.LINK_PREVIEWS ||
      !clientId ||
      !OrgParams.safeParse(c.req.param()).success ||
      !input.success ||
      !(await deps.adapters.rateLimiter.consume("github-preview:" + userId, LINK_PREVIEWS_PER_PERSON)).allowed
    )
      return c.json({ preview: null });
    const { messageId, url } = input.data;
    const eligibleGitHubMessage = () => mayPreviewLink(deps.db, userId, orgId, messageId, url);
    if (!(await eligibleGitHubMessage())) return c.json({ preview: null });
    const preview = await privateGitHubPreview(
      deps.db,
      deps.adapters.keyWrapper,
      {
        apiUrl: "https://api.github.com",
        fetch: deps.extras?.http ?? fetch,
        clientSecret: githubAppOf(deps)?.clientSecret,
      },
      clientId,
      orgId,
      userId,
      url,
    ).catch(() => null);
    const extra = preview ? await extras(orgId, userId, url, true) : null;
    return c.json({ preview: preview && extra && (await eligibleGitHubMessage()) ? { ...preview, ...extra } : null });
  });
  const ThumbnailParams = OrgParams.extend({ messageId: z.uuid(), imageId: z.uuid() });
  app.get("/organizations/:orgId/link-preview-thumbnail/:messageId/:imageId", async (c) => {
    const params = ThumbnailParams.safeParse(c.req.param());
    const notFound = () => apiError(c, 404, "not_found", "No link preview thumbnail");
    if (!deps.config.LINK_PREVIEWS || !params.success) return notFound();
    const { orgId, messageId, imageId } = params.data;
    const { id: userId } = c.get("user");
    const cached = previews.thumbnail(orgId, imageId);
    if (!cached || !(await mayPreviewLink(deps.db, userId, orgId, messageId, cached.url))) return notFound();
    // Asked again each time it shows, as an agent's image is: who may no longer see the link gets nothing from a cache,
    // and who may gets a 304. Its id names these very bytes.
    const etag = `"${imageId}"`;
    const headers = { etag, "cache-control": "private, no-cache" };
    if (etagMatches(c.req.header("if-none-match"), etag)) return new Response(null, { status: 304, headers });
    return c.body(cached.image as Uint8Array<ArrayBuffer>, 200, {
      ...headers,
      "content-type": "image/webp",
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
    });
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/link-preview",
      tags: ["Chat"],
      security,
      summary: "What a page says about itself (Open Graph, oEmbed), for the card under a link in a message (members)",
      description:
        "`preview` is null when previews are off or there is nothing to show: no `messageId` (a message the person reads, with this address in it), an address in an agent's message that neither a person typed there nor its run found by a web search or opened, not an https address, an address on a private network, a page that didn't answer in 5 s or has no title. Kept by the server for a day (an hour when empty). 429 past 120 a minute.",
      request: {
        params: OrgParams,
        query: z.object({
          url: z.string().min(1).max(LINK_PREVIEW_LIMITS.urlMax),
          messageId: z.uuid().optional().openapi({ description: "The message the address is in." }),
        }),
      },
      responses: {
        200: json(z.object({ preview: LinkPreview.nullable() })),
        429: errorResponse("Too many requests"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { url, messageId } = c.req.valid("query");
      const user = c.get("user");
      if (!(await getMembership(deps.db, user.id, orgId))) {
        return apiError(c, 403, "forbidden", "You are not a member of this organization");
      }
      const answer = await previewFor(orgId, user.id, url, messageId);
      if (answer === "limited") return apiError(c, 429, "rate_limited", "Slow down");
      c.header("Cache-Control", "private, no-store");
      return c.json(answer, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/link-previews",
      tags: ["Chat"],
      security,
      summary: "The cards of several links in one request (members)",
      description:
        "Each as `GET …/link-preview` answers it, by the same checks; a `POST` for the addresses it carries, it changes nothing. Null in a link's place: its site hasn't answered yet, or this person asked for too many. Ask for that one with `GET …/link-preview`, so a slow site holds no other card back.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            links: z
              .array(z.object({ url: z.string().min(1).max(LINK_PREVIEW_LIMITS.urlMax), messageId: z.uuid() }))
              .min(1)
              .max(LINKS_AT_ONCE),
          }),
        ),
      },
      responses: {
        200: json(z.object({ previews: z.array(z.object({ preview: LinkPreview.nullable() }).nullable()) })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { links } = c.req.valid("json");
      const user = c.get("user");
      if (!(await getMembership(deps.db, user.id, orgId)))
        return apiError(c, 403, "forbidden", "You are not a member of this organization");
      const answers: (PreviewAnswer | null)[] = links.map(() => null);
      const may = previewScope(
        deps.db,
        user.id,
        orgId,
        links.map((link) => link.messageId),
      );
      let next = 0;
      // A few at a time, as a browser asks.
      const worker = async () => {
        for (let i = next++; i < links.length; i = next++) {
          const link = links[i] as (typeof links)[number];
          const answer = await previewFor(orgId, user.id, link.url, link.messageId, may).catch(
            () => "limited" as const,
          );
          if (answer !== "limited") answers[i] = answer;
        }
      };
      await Promise.race([Promise.all(Array.from({ length: 6 }, worker)), Bun.sleep(LINKS_WAIT_MS)]);
      c.header("Cache-Control", "private, no-store");
      return c.json({ previews: [...answers] }, 200);
    },
  );
  return app;
}
