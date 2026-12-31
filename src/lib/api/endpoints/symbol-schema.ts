import { z } from "zod";
import { SYMBOL_IMAGE_TYPES } from "@/lib/symbols/rules";

/** Apart from the endpoints, which need those of bases: the export of a workspace only needs this. */
export const symbolSchema = z.object({
  kind: z
    .enum(["workspace", "project", "teamspace", "base", "page", "board"])
    .meta({
      description: "What the symbol belongs to.",
    }),
  id: z.uuid().meta({ description: "Id of the object the symbol belongs to." }),
  icon: z.string().nullable().meta({
    description:
      "Name of an icon of Lucide, null without one and for one that Qatlas One no longer has.",
  }),
  color: z.string().nullable().meta({
    description:
      "#rrggbb in lower case, null without one. A project without one shows the color of the project itself.",
  }),
  showsImage: z.boolean().meta({
    description: "Whether the image is shown instead of the icon.",
  }),
  image: z
    .object({
      id: z.uuid().meta({ description: "Another image has another id." }),
      contentType: z.enum(
        Object.keys(SYMBOL_IMAGE_TYPES) as (keyof typeof SYMBOL_IMAGE_TYPES)[],
      ),
      size: z.int().meta({ description: "In bytes." }),
    })
    .nullable()
    .meta({
      description:
        "Kept while the icon is shown, until somebody removes it. null without one.",
    }),
  pendingImage: z
    .object({
      state: z.enum(["pending", "blocked"]).meta({
        description:
          "pending: waits for the virus scan, everything stays as it is until then. blocked: discarded because of a finding.",
      }),
      threat: z
        .string()
        .optional()
        .meta({ description: "The finding, only with blocked." }),
    })
    .nullable()
    .meta({
      description:
        "An image that is not in use yet. Only for the account that sent it, null for everybody else.",
    }),
  version: z.int().min(0).meta({
    description:
      "Needed to change the symbol. 0 until something was chosen. It is not the version of the object, and it also goes up when the virus scan releases an image.",
  }),
});
