/** The input of an agent: simple values, from which the elements are made. */

import { z } from "zod";
import { MAX_COORDINATE } from "./limits";

const SHAPES = ["rectangle", "ellipse", "diamond"] as const;
const TYPES = [...SHAPES, "text", "frame", "image", "arrow", "line"] as const;

const length = z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE);
const reference = z.string().min(1).max(64);

const end = (which: string) =>
  reference.nullable().meta({
    description: `Arrows and lines only: the element the ${which} is bound to, by its ID or by the ref of a new one. The line then ends at its edge and follows it. null frees it.`,
  });
const FIELDS = {
  x: length.meta({
    description:
      "Left edge in pixels. Not needed for an arrow with from and to.",
  }),
  y: length.meta({ description: "Upper edge in pixels, growing downwards." }),
  width: length.meta({
    description:
      "Without it a shape is as large as its text needs. For an arrow or line how far the end lies from the start.",
  }),
  height: length,
  angle: z.number().meta({ description: "In radians, clockwise." }),
  text: z.string().max(20_000).meta({
    description:
      "Of a text, or the label in the middle of a shape or arrow. An empty one removes the label.",
  }),
  from: end("start"),
  to: end("end"),
  frame: reference.nullable().meta({
    description: "ID or ref of the frame it belongs to, null for none.",
  }),
  name: z.string().max(200).nullable().meta({
    description: "The title of a frame.",
  }),
  file: z.uuid().meta({
    description:
      "Images only: a file in the place of the board that the account may see.",
  }),
  link: z.string().max(2_000).nullable().meta({
    description:
      "http, https, mailto, tel or a path of this instance. Anything else is left out.",
  }),
  strokeColor: z.string().max(32).meta({
    description: "Of outline and text, such as #1e1e1e.",
  }),
  backgroundColor: z.string().max(32).meta({
    description: "Of the filling, such as #a5d8ff or transparent.",
  }),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]),
  strokeWidth: z.number().min(0).max(100),
  strokeStyle: z.enum(["solid", "dashed", "dotted"]),
  roughness: z.number().min(0).max(2).meta({
    description: "How hand-drawn it looks, 0 for clean lines.",
  }),
  opacity: z.number().min(0).max(100).meta({ description: "In percent." }),
  fontSize: z.number().min(1).max(1_000),
  textAlign: z.enum(["left", "center", "right"]),
};

const fields = z.strictObject(FIELDS).partial();

export const drawSchema = z.strictObject({
  add: z
    .array(
      fields.extend({
        type: z.enum(TYPES),
        ref: reference.optional().meta({
          description:
            "A name of your own for this call, for from, to and frame of others. The answer gives its ID.",
        }),
      }),
    )
    .optional()
    .meta({ description: "New elements. They lie above all others." }),
  change: z
    .array(fields.extend({ id: reference }))
    .optional()
    .meta({
      description:
        "Only what is sent changes. Bound arrows follow a shape that moves.",
    }),
  remove: z.array(reference).optional().meta({
    description:
      "IDs. A label goes with its shape, bound arrows stay and are freed.",
  }),
});

export type DrawInput = z.infer<typeof drawSchema>;
export type Values = z.infer<typeof fields>;
