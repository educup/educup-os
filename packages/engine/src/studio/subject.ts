import { sha256 } from "../crypto";
import type { Scope } from "./access";
/** Stable opaque subject for this app. Cross-application accounts are never joined by email. */
export const subjectId = ({ orgId, appId }: Scope, userId: string) => {
  const bits = sha256(JSON.stringify(["workspace-app-subject-v1", orgId, appId, userId]));
  return [
    bits.slice(0, 8),
    bits.slice(8, 12),
    "8" + bits.slice(13, 16),
    "a" + bits.slice(17, 20),
    bits.slice(20, 32),
  ].join("-");
};
