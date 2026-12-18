export type PhoneSystem = "ios" | "android";

export function detectPhone(ua: string, touches: number): PhoneSystem | undefined {
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touches > 1)) return "ios";
  return undefined;
}

// The EducUp Team closed track is available to members of the Google group.
export const distribution: { group: string; playReady: boolean; testFlight?: string; unlisted?: string } = {
  group: "https://groups.google.com/g/educup-os/about",
  playReady: true,
};

export const phoneStores = [
  { id: "ios", mark: "apple", href: "/download?system=ios" },
  { id: "android", mark: "android", href: "/download?system=android" },
] as const;
