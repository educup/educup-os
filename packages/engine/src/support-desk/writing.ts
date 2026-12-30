import { type Mark, marksValid, styles, textRuns } from "@agenteschat/ui/support-writing";
import { z } from "zod";
import { ValidationError } from "../errors";
export const marksSchema = z
  .array(
    z
      .object({
        start: z.number().int().min(0).max(24999),
        end: z.number().int().min(1).max(25000),
        style: z.enum(styles),
      })
      .strict(),
  )
  .max(100)
  .optional();
export const escaped = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\n", "<br>");
// The client cannot supply HTML, a hidden URL, a tag or an attribute.
export function formatted(text: string, marks?: Mark[]) {
  if (!marks?.length) return escaped(text);
  if (!marksValid(text, marks)) throw new ValidationError("Check the selected text and formatting.");
  return textRuns(text, marks)
    .map(({ value, style }) => {
      const safe = escaped(value);
      switch (style) {
        case "bold":
          return "<b>" + safe + "</b>";
        case "italic":
          return "<i>" + safe + "</i>";
        case "link":
          return '<a href="' + safe + '">' + safe + "</a>";
        default:
          return safe;
      }
    })
    .join("");
}

export const plain = (v: string) =>
  v
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]{1,256}>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .trim();
