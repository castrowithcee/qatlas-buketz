/** The input of an agent: simple values, from which the elements are made. */

import { z } from "zod";
import { MAX_COORDINATE } from "./limits";

const SHAPES = ["rectangle", "ellipse", "diamond"] as const;
const TYPES = [...SHAPES, "text", "frame", "image", "arrow", "line"] as const;

const length = z.number().min(-MAX_COORDINATE).max(MAX_COORDINATE);
const reference = z.string().min(1).max(64);

const FIELDS = {
  x: length,
  y: length,
  width: length,
  height: length,
  angle: z.number(),
  text: z.string().max(20_000),
  from: reference.nullable(),
  to: reference.nullable(),
  frame: reference.nullable(),
  name: z.string().max(200).nullable(),
  file: z.uuid(),
  link: z.string().max(2_000).nullable(),
  strokeColor: z.string().max(32),
  backgroundColor: z.string().max(32),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]),
  strokeWidth: z.number().min(0).max(100),
  strokeStyle: z.enum(["solid", "dashed", "dotted"]),
  roughness: z.number().min(0).max(2),
  opacity: z.number().min(0).max(100),
  fontSize: z.number().min(1).max(1_000),
  textAlign: z.enum(["left", "center", "right"]),
};

const fields = z.strictObject(FIELDS).partial();

export const drawSchema = z.strictObject({
  add: z
    .array(fields.extend({ type: z.enum(TYPES), ref: reference.optional() }))
    .optional(),
  change: z.array(fields.extend({ id: reference })).optional(),
  remove: z.array(reference).optional(),
});

export type DrawInput = z.infer<typeof drawSchema>;
export type Values = z.infer<typeof fields>;
