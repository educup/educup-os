export type PhoneSystem = "ios" | "android";

export function detectPhone(ua: string, touches: number): PhoneSystem | undefined {
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touches > 1)) return "ios";
  return undefined;
}

// Enable links only after checking enrollment with a fresh tester account.
export const distribution: { group?: string; testFlight?: string; unlisted?: string } = {};

export const phoneStores = [
  { id: "ios", mark: "apple", href: "/download?system=ios" },
  { id: "android", mark: "android", href: "/download?system=android" },
] as const;
