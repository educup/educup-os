export interface PhoneStore {
  id: "ios" | "android";
  /** The maker's mark drawn beside the label (`ProviderLogo`). */
  mark: "apple" | "android";
  href: string;
}

/**
 * Where to get the phone apps, iPhone first: the download page of this fork's own site, which explains each system's
 * way in. `site`: its address, where the page isn't the app's own (the desktop app's settings).
 */
export const phoneStoresAt = (site = ""): PhoneStore[] => [
  { id: "ios", mark: "apple", href: `${site}/download?system=ios` },
  { id: "android", mark: "android", href: `${site}/download?system=android` },
];

export const phoneStores: readonly PhoneStore[] = phoneStoresAt();
