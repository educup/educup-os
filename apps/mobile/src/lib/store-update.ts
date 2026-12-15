export const HOUR = 60 * 60 * 1000;

export function shouldOffer(version: string, previous: string | null, now: number) {
  const [last, at] = previous?.split(":") ?? [];
  const elapsed = now - Number(at);
  return version !== last || !Number.isFinite(elapsed) || elapsed < 0 || elapsed >= 24 * HOUR;
}

function newer(next: string, installed: string) {
  const valid = /^\d+(\.\d+){0,2}$/;
  if (!valid.test(next) || !valid.test(installed)) return false;
  const current = installed.split(".").map(Number);
  const candidate = next.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const difference = (candidate[i] ?? 0) - (current[i] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

export function appleUpdate(data: unknown, bundle: string, installed: string) {
  if (!data || typeof data !== "object" || !("results" in data) || !Array.isArray(data.results)) return;
  const app = data.results.find((item) => item?.bundleId === bundle && item?.wrapperType === "software");
  if (!Number.isSafeInteger(app?.trackId) || app.trackId <= 0 || typeof app.version !== "string") return;
  if (newer(app.version, installed))
    return { version: app.version, url: `https://apps.apple.com/app/id${app.trackId}` };
}

/** A cancelled native dialog is a completed interaction. Only a failed launch falls back to the listing. */
export async function startStoreUpdate(
  update: { version: string; url: string },
  play: { check(version: number): Promise<string> } | null,
  open: (url: string) => Promise<unknown>,
) {
  if (play && (await play.check(Number(update.version)).catch(() => "unavailable")) === "handled") return;
  await open(update.url);
}
