import { z } from "zod";
import { COLORS } from "@/lib/catalogs/rules";
import { BASE_VIEW_PRESENTATIONS } from "./rules";

/**
 * What everybody reads of a base on a public page: finished texts, without any id. The worker writes it and the
 * public page takes nothing in another form.
 */

const cellSchema = z.union([
  z.strictObject({ text: z.string() }),
  z.strictObject({ text: z.string(), href: z.string() }),
  z.strictObject({
    options: z.array(
      z.strictObject({ name: z.string(), color: z.enum(COLORS) }),
    ),
  }),
  /** Empty. */
  z.null(),
]);
export const publicBaseContentSchema = z.strictObject({
  presentation: z.enum(BASE_VIEW_PRESENTATIONS),
  columns: z.array(z.string()).min(1),
  groups: z.array(
    z.strictObject({
      /** Null for the one group of a view without any. */
      name: z.string().nullable(),
      /** Of a group by an address, which is hidden like in a cell when it leads into the instance. */
      href: z.string().optional(),
      rows: z.array(z.array(cellSchema)),
    }),
  ),
  /** Whether there are entries beyond these. */
  more: z.boolean(),
});
export type PublicBaseCell = z.output<typeof cellSchema>;
export type PublicBaseContent = z.output<typeof publicBaseContentSchema>;
