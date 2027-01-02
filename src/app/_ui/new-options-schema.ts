import { z } from "zod";
import { COLORS } from "@/lib/catalogs/rules";

/** The values of a new field as the page sends them. Names and icons the operations check. */
export const NEW_OPTIONS = z
  .array(
    z.object({
      name: z.string(),
      color: z.enum(COLORS).optional(),
      icon: z.string().nullish(),
    }),
  )
  .max(500);

/** Those that a form carries; none where it carries nothing. */
export const formOptions = (form: FormData) =>
  NEW_OPTIONS.parse(JSON.parse(String(form.get("options") || "[]")));
