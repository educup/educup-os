import { pathToFileURL } from "node:url";

// A compiled server lives in Bun's virtual filesystem. Its assets and dependencies stay on disk.
declare const AGENTES_IMAGE_ROOT: string | undefined;
export const engineSource =
  typeof AGENTES_IMAGE_ROOT === "string"
    ? pathToFileURL(`${AGENTES_IMAGE_ROOT}/packages/engine/src/image-assets.ts`).href
    : null;
