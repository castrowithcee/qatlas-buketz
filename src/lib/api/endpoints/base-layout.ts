import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import { DIAGRAM_KINDS, DIAGRAM_MAX } from "@/lib/bases/rules";
import type { Endpoint } from "../contract";
import { baseParamsSchema } from "./zugriff";

/** Where the cards of the diagram of the relations stand, part of the area of the bases. */

const coordinate = z.int().min(0).max(DIAGRAM_MAX);
const position = z.strictObject({
  node: z.union([z.uuid(), z.enum(DIAGRAM_KINDS)]).meta({
    description:
      "Id of a table, of this base or one that it has links with, or task, project or page for the card of those, or hidden for the one of the targets that the account does not see.",
  }),
  x: coordinate.meta({ description: "Pixels from the left at 16px text." }),
  y: coordinate.meta({ description: "Pixels from the top at 16px text." }),
});

export const baseLayoutSchema = z.object({
  positions: z.array(position).meta({
    description:
      "Only the cards that somebody has arranged, the others find a free place by themselves.",
  }),
});
export const baseLayoutChangeSchema = z.strictObject({
  positions: z.array(position).min(1).max(500),
});

const LAYOUT = "/api/v1/bases/{baseId}/layout";

export const baseLayoutEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: LAYOUT,
    summary: "The arrangement of the diagram of the relations of a base",
    description: "The same for everybody who sees the base.",
    params: baseParamsSchema,
    responses: { 200: baseLayoutSchema },
  },
  {
    method: "PATCH",
    path: LAYOUT,
    summary: "Move cards of the diagram of the relations",
    description: `For everybody. Needs the right to manage the base. Cards that are not named stay where they are. ${BASE_NOT_PROTECTED}`,
    params: baseParamsSchema,
    body: baseLayoutChangeSchema,
    responses: { 200: baseLayoutSchema },
    errors: [409],
  },
];
