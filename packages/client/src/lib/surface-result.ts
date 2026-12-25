/**
 * How a surface's own sign-in page ended, as it sends the person back (`/surface-link?surface=&result=`, ADR 0344 §6):
 * `pending` waits on their confirm; the others linked nothing.
 */
export const SURFACE_LINK_RESULTS = ["pending", "denied", "expired", "failed"] as const;
export type SurfaceLinkResult = (typeof SURFACE_LINK_RESULTS)[number];
export const isSurfaceLinkResult = (v: unknown): v is SurfaceLinkResult =>
  SURFACE_LINK_RESULTS.includes(v as SurfaceLinkResult);
