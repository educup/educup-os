// agentes.chat service worker: notifications in this browser (Web Push, ADR 0071), and the app's page when the network
// is slow or gone, where the server says so (`KEEP_PAGE`, ADR 0330): it then sends this file with `self.KEEP_PAGE = true`
// ahead of it. Without that there is no fetch handler, nothing is kept and the app loads exactly as with no worker.

/** What a click on a notification asks of a tab already open (`PUSH_OPEN_MESSAGE` in web-push.ts). */
const OPEN_MESSAGE = "agentes.push.open";
const ICON = "/email/mark.png";
const BADGE = "/push-badge.png";

/** Where the app's page is kept, and how long the network has to answer before the kept one opens. */
const PAGES = "agentes-page";
const PAGE = "/index.html";
const PAGE_WAIT_MS = 500;
/** The page opened is an older one than the server has now (`PAGE_OLD_MESSAGE` in page-worker.ts). */
const PAGE_OLD_MESSAGE = "agentes.page.old";

// A new version takes over at once: what it keeps is the page alone, good for any version of it.
self.addEventListener("install", (event) => {
  self.skipWaiting();
  if (!self.KEEP_PAGE) return;
  // Everything but the pages goes straight to the network, without waking this worker, where the browser can.
  try {
    event
      .addRoutes?.([
        { condition: { urlPattern: "/assets/*" }, source: "network" },
        { condition: { urlPattern: "/api/*" }, source: "network" },
      ])
      ?.catch?.(() => {});
  } catch {
    // Asked in another way than this browser knows: they pass through here, untouched.
  }
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      // The page is asked for while this worker wakes, not after.
      self.registration.navigationPreload?.[self.KEEP_PAGE ? "enable" : "disable"]().catch(() => {}),
      self.KEEP_PAGE ? undefined : self.caches?.delete(PAGES).catch(() => {}),
      self.clients.claim(),
    ]),
  );
});

/** The addresses that open the app itself, which all answer with one page. */
const opensApp = (pathname) => pathname === "/" || pathname.startsWith("/org/");

/** The app's page as the server answers it now, to keep; anything else it says at those addresses isn't. */
const isPage = (res) =>
  res.status === 200 &&
  res.type === "basic" &&
  !res.redirected &&
  res.headers.get("x-agentes-keep-page") === "1" &&
  (res.headers.get("content-type") ?? "").startsWith("text/html");

/** Keeps the page the server answered, in place of `kept`; whoever opened `kept` hears that it is an older one. */
async function keepPage(res, kept, clientId) {
  const pages = await caches.open(PAGES);
  // The address moved, or the server no longer has its page kept: the next opening is the server's alone.
  if (!isPage(res)) return res.status >= 500 ? undefined : pages.delete(PAGE);
  const before = kept ? await kept.text() : null;
  const now = await res.clone().text();
  if (now === before) return;
  await pages.put(PAGE, res);
  if (before === null || !clientId) return;
  (await self.clients.get(clientId))?.postMessage({ type: PAGE_OLD_MESSAGE });
}

function openPage(event) {
  const { request } = event;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !opensApp(url.pathname)) return;
  const answer = Promise.resolve(event.preloadResponse).then((res) => res ?? fetch(request));
  const kept = caches
    .open(PAGES)
    .then((pages) => pages.match(PAGE))
    .catch(() => undefined);
  // Asked to be read again (a reload, a new version whose files are gone): the server's, or the kept one without it.
  const again = request.cache === "reload" || request.cache === "no-cache" || request.cache === "no-store";
  let old = false;
  event.respondWith(
    kept.then((page) => {
      if (!page) return answer;
      const own = () => {
        old = true;
        return page.clone();
      };
      const late = again ? [] : [new Promise((done) => setTimeout(done, PAGE_WAIT_MS)).then(() => own())];
      return Promise.race([answer.then((res) => res, own), ...late]);
    }),
  );
  event.waitUntil(
    Promise.all([answer.then((res) => res.clone()), kept])
      .then(([res, page]) => keepPage(res, page, old ? event.resultingClientId : ""))
      .catch(() => {}),
  );
}
if (self.KEEP_PAGE) self.addEventListener("fetch", openPage);

/** Only this site's own pages, never the API; anything else opens the inbox's home. */
function inAppUrl(url) {
  try {
    const parsed = new URL(typeof url === "string" && url ? url : "/", self.location.origin);
    if (parsed.origin !== self.location.origin || parsed.pathname.startsWith("/api/")) return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

/** An id that goes in a path as it is (`ID` in apps/web/src/lib/push-open.ts). */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const isId = (value) => typeof value === "string" && ID.test(value);
const PLACE_KEYS = ["channelId", "threadId", "approvalId", "missionId", "handoffId"];

/** The push's `data` (which notification, in which workspace), checked; `null` without one to open. */
function readOpenData(raw) {
  if (!raw || typeof raw !== "object" || !isId(raw.orgId) || !isId(raw.notificationId)) return null;
  const data = { orgId: raw.orgId, notificationId: raw.notificationId };
  if (typeof raw.kind === "string" && /^[a-z_]{1,40}$/.test(raw.kind)) data.kind = raw.kind;
  for (const key of PLACE_KEYS) if (isId(raw[key])) data[key] = raw[key];
  // Whose it is: a browser signed in with several accounts opens it as theirs (`?as=`, apps/web/src/lib/accounts.ts).
  if (isId(raw.user)) data.user = raw.user;
  return data;
}

/** The address a new tab opens for a click: as the account the push is for, when it names one. */
function asAccount(url, open) {
  if (!open?.user) return url;
  return `${url}${url.includes("?") ? "&" : "?"}as=${encodeURIComponent(open.user)}`;
}

/**
 * Where a click goes: the notification itself (the inbox opens it on load and steps aside, `pushOpenPath` in
 * apps/web/src/lib/push-open.ts), else the push's own address.
 */
function openUrl(url, open) {
  if (open) return inAppUrl(`/org/${open.orgId}/notifications?open=${encodeURIComponent(open.notificationId)}`);
  return inAppUrl(url);
}

function readPayload(event) {
  if (!event.data) return null;
  try {
    const data = event.data.json();
    if (!data || typeof data !== "object") return null;
    const open = readOpenData(data.data);
    return {
      title: typeof data.title === "string" && data.title ? data.title : "EducUp OS",
      body: typeof data.body === "string" ? data.body : "",
      tag: typeof data.tag === "string" && data.tag ? data.tag : undefined,
      url: openUrl(data.url, open),
      open,
    };
  } catch {
    return null;
  }
}

/** A tab of the app the person is looking at right now (visible and focused). */
async function lookingAtApp() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((client) => client.visibilityState === "visible" && client.focused);
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  if (!payload) return;
  event.waitUntil(
    (async () => {
      const options = {
        body: payload.body,
        icon: ICON,
        badge: BADGE,
        data: { url: payload.url, open: payload.open },
        renotify: false,
      };
      // A call ringing stays on screen until it is answered or it stops (the page closes it then): the system's own
      // notices go away in seconds, before a person away from the tab looks.
      if (payload.open?.kind === "call_incoming") options.requireInteraction = true;
      if (payload.tag) options.tag = payload.tag;
      if (await lookingAtApp()) {
        // The person is in the app, which already shows this (the inbox, the badge, the chat). Browsers want
        // a notification for every push (`userVisibleOnly`): Safari ends a subscription after a few pushes
        // without one, and Chrome may show its own "updated in the background" note. So the safe way is to
        // show it silently and close it at once, instead of skipping it. Its tag (its own when the push has
        // none) closes just this one, never the others still waiting in the system's list.
        const tag = payload.tag ?? `agentes-quiet-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        await self.registration.showNotification(payload.title, { ...options, tag, silent: true });
        const shown = await self.registration.getNotifications({ tag });
        for (const notification of shown) notification.close();
        return;
      }
      await self.registration.showNotification(payload.title, options);
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const open = readOpenData(event.notification.data?.open);
  const url = openUrl(event.notification.data?.url, open);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const same = windows.filter((client) => new URL(client.url).origin === self.location.origin);
      const client = same.find((c) => c.focused) ?? same.find((c) => c.visibilityState === "visible") ?? same[0];
      if (client) {
        // The app opens the notification without loading the page again (`listenForPushOpens`): the same
        // place a click in its inbox goes, marked read the same way.
        await client.focus().catch(() => {});
        client.postMessage({ type: OPEN_MESSAGE, url, data: open });
        return;
      }
      // No tab to ask: the browser moves to the account the notification is for (ADR 0183), then the tab opens. The
      // address names it only so the tab starts clean; a link alone never moves the account.
      if (open?.user) {
        await fetch("/api/app/device-accounts/switch", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: open.user }),
        }).catch(() => {});
      }
      await self.clients.openWindow(asAccount(url, open));
    })(),
  );
});

// Clear on read (ADR 0071): an open page closes what the person already read, finished or snoozed elsewhere.
// The server never pushes a "clear" to browsers (a push that shows nothing ends Safari's subscription and makes
// Chrome show its own notice), so the page asks here: "push-shown" answers the tags shown now (each one a
// notification's id), "push-clear" closes the ones with these tags (`PUSH_CLEAR_MESSAGE` in web-push.ts).
self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "push-clear") {
    const tags = Array.isArray(data.tags) ? data.tags.filter((tag) => typeof tag === "string" && tag) : [];
    event.waitUntil(
      Promise.all(
        tags.slice(0, 500).map(async (tag) => {
          for (const notification of await self.registration.getNotifications({ tag })) notification.close();
        }),
      ).catch(() => {}),
    );
    return;
  }
  if (data.type === "push-shown") {
    const port = event.ports?.[0];
    event.waitUntil(
      self.registration
        .getNotifications()
        .then((shown) => {
          const reply = { type: "push-shown", tags: [...new Set(shown.map((n) => n.tag).filter(Boolean))] };
          if (port) port.postMessage(reply);
          else event.source?.postMessage(reply);
        })
        .catch(() => {}),
    );
  }
});

async function serverKey() {
  const res = await fetch("/api/app/push/web", {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return typeof data?.publicKey === "string" ? data.publicKey : null;
}

function keyBytes(base64url) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(`${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// The browser replaced the subscription (expired, or keys rotated): subscribe again with the server's key (the
// old one when it can't be asked) and tell the server, best effort. The locale is the browser's: a service
// worker can't read the app's choice.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      let subscription = event.newSubscription ?? null;
      if (!subscription) {
        const current = await serverKey()
          .then((k) => (k ? keyBytes(k) : null))
          .catch(() => null);
        const key = current ?? event.oldSubscription?.options?.applicationServerKey ?? null;
        if (!key) return;
        subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
      }
      const json = subscription.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return;
      await fetch("/api/app/push/devices", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          platform: "web",
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
          locale: self.navigator.language || "pt-BR",
        }),
      });
      const before = event.oldSubscription?.endpoint;
      if (before && before !== json.endpoint) {
        // In the body: an endpoint's encoded slashes in a path don't survive every proxy.
        await fetch("/api/app/push/devices/forget", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ token: before }),
        });
      }
    })().catch(() => {}),
  );
});
