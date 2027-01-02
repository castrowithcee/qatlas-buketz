import { z } from "zod";
import { COLORS } from "@/lib/catalogs/rules";

/**
 * What everybody reads of a base on a public page: finished texts, without any id. The worker writes it and the
 * public page takes nothing in another form.
 */

/** Not a chart, whose numbers would tell of entries and fields that nobody confirmed. */
const PUBLIC_PRESENTATIONS = ["table", "list", "gallery", "board"] as const;
export type PublicPresentation = (typeof PUBLIC_PRESENTATIONS)[number];
export const isPublicPresentation = (
  presentation: string,
): presentation is PublicPresentation =>
  (PUBLIC_PRESENTATIONS as readonly string[]).includes(presentation);

const cellSchema = z.union([
  z.strictObject({ text: z.string() }),
  z.strictObject({ text: z.string(), href: z.string() }),
  z.strictObject({
    options: z.array(
      z.strictObject({
        name: z.string(),
        color: z.enum(COLORS),
        icon: z.string().optional(),
      }),
    ),
  }),
  /** Empty. */
  z.null(),
]);
export const publicBaseContentSchema = z.strictObject({
  presentation: z.enum(PUBLIC_PRESENTATIONS),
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
