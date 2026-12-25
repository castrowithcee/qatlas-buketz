import { z } from "zod";
import { BASE_EDITORS_MAX, BASE_PROTECTIONS } from "@/lib/bases/rules";
import type { Endpoint } from "../contract";
import { baseParamsSchema } from "./zugriff";

/** How a base is guarded against changes, part of the area of the bases. */

const BASE = "/api/v1/bases/{baseId}";
const PROTECTION = `${BASE}/protection`;

/** Of every change that a protected base refuses. */
export const BASE_NOT_PROTECTED = `403 base_restricted while only others may change the base, 409 base_locked while it is locked, see GET ${PROTECTION}.`;

export const baseProtectionField = z.enum(BASE_PROTECTIONS).meta({
  description:
    "locked: against changes by mistake. Its entries, fields, tables, shared views, rules, name, description, time zone and symbol cannot be changed by anybody, also not through an app, an attempt answers 409 base_locked. restricted: only the people and groups on its list change it, for all others that answers 403 base_restricted. Other states may be added.",
});

export const baseProtectionChangeSchema = z.strictObject({
  protection: z.enum(["none", "locked"]),
});
const baseProtectionSchema = z.object({
  protection: baseProtectionField,
  canChange: z.boolean().meta({
    description:
      "Whether the account may change the entries of the base now, with this token.",
  }),
  restriction: z
    .object({
      editors: z
        .array(
          z.object({
            kind: z.enum(["account", "group"]),
            id: z.uuid(),
            name: z.string(),
          }),
        )
        .nullable()
        .meta({
          description:
            "Who is on the list, as far as the account sees them among the members and groups of the base anyway. The list gives nobody the right to edit. null for a token that is restricted to some places.",
        }),
      hiddenEditors: z.int().nullable().meta({
        description: "How many are on the list besides, null like editors.",
      }),
    })
    .nullable()
    .meta({ description: "null while everybody with the right may edit." }),
});
const editorIds = (what: string) =>
  z
    .array(z.uuid())
    .max(BASE_EDITORS_MAX)
    .default([])
    .meta({
      description: `The ${what} that may change the base from now on, among those who may edit in it. Whoever is left out loses it, those the account only knows the number of stay.`,
    });
export const baseEditorsSchema = z.strictObject({
  accounts: editorIds("accounts"),
  groups: editorIds("groups"),
});

const BY_A_MANAGER =
  "Needs the permission to manage the base and a session, a token answers 403 token_not_allowed.";

/** `base`: what a base is answered as. */
export const baseProtectionEndpoints = (base: z.ZodType): Endpoint[] => [
  {
    method: "GET",
    path: PROTECTION,
    summary: "How a base is protected",
    description:
      "Whether the account may change the base and who may, for everybody who may see it.",
    params: baseParamsSchema,
    responses: { 200: baseProtectionSchema },
  },
  {
    method: "PUT",
    path: PROTECTION,
    summary: "Lock or unlock a base",
    description:
      "Guards a base against changes by mistake, also of the account that locks it. Not a right: needs the permission to edit in the base, and whoever has that also unlocks it. Reading, comments, files in its area, personal views, members, archiving and deleting go on. Apps show it and take no input, their drafts can still be changed. A rule that would change an entry fails with base_locked. Needs no version, and sending what is already set changes nothing. 403 base_restricted while the base is restricted, also for those on its list. Returns the base.",
    params: baseParamsSchema,
    body: baseProtectionChangeSchema,
    responses: { 200: base },
    batch: async () =>
      (await import("@/app/api/v1/bases/[baseId]/protection/route")).PUT,
  },
  {
    method: "PUT",
    path: `${BASE}/editors`,
    summary: "Restrict a base to certain people",
    description: `Only these accounts and groups change the base from now on, archiving and deleting included. All others go on to read it, also whoever manages it. The list gives nobody the right to edit. An empty one leaves the base to nobody. A rule that changes entries and acts for somebody who is not on the list halts with base_restricted. Sending it again replaces the list. ${BY_A_MANAGER} It is not necessary to be on the list. 400 when one of them is unknown, hidden or may not edit. Ends a lock. Returns the base.`,
    params: baseParamsSchema,
    body: baseEditorsSchema,
    responses: { 200: base },
  },
  {
    method: "DELETE",
    path: `${BASE}/editors`,
    summary: "End the restriction of a base",
    description: `Everybody who may edit in the base changes it again, and the list is gone. Halted rules stay halted. ${BY_A_MANAGER} Returns the base.`,
    params: baseParamsSchema,
    responses: { 200: base },
  },
];
