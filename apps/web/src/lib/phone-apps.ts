export type PhoneSystem = "ios" | "android";

export function detectPhone(ua: string, touches: number): PhoneSystem | undefined {
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touches > 1)) return "ios";
  return undefined;
}

// Group enrollment is available before Play approves the closed track.
export const distribution: { group: string; playReady: boolean; testFlight?: string; unlisted?: string } = {
  group: "https://groups.google.com/g/educup-os/about",
  playReady: false,
};

export const phoneStores = [
  { id: "ios", mark: "apple", href: "/download?system=ios" },
  { id: "android", mark: "android", href: "/download?system=android" },
] as const;
