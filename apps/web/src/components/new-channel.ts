import { lazyDialog } from "@/lib/lazy-dialog";

/** "Criar canal": its code comes while the workspace is idle, or when it first opens. */
export const NewChannelDialog = lazyDialog(() => import("./NewChannelDialog").then((m) => m.NewChannelDialog), "idle");
