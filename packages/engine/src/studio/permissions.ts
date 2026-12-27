import { z } from "zod";
export const connectionList = z
  .array(
    z.enum([
      "chat.search",
      "calendar.read",
      "tasks.search",
      "drive.search",
      "wiki.search",
      "connectors.list",
      "model.summarize",
    ]),
  )
  .max(7)
  .refine((items) => new Set(items).size === items.length);
