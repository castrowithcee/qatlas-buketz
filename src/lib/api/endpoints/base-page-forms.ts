import { z } from "zod";
import { formSettingsSchema } from "@/lib/apps/format";
import { MAX_PAGE_FORMS } from "@/lib/bases/rules";
import { appGapSchema, versionField, type Endpoint } from "../contract";
import { formFieldSchema } from "./app-access";
import { BASE_NOT_PROTECTED } from "./base-protection";
import { appFormSchema } from "./app-forms";
import { NOT_LOCKED, pageParamsSchema } from "./projektwissen";

/** Forms of a base for places on a page, part of the area of the bases. */

const settings = formSettingsSchema.meta({
  description:
    "What the form asks for, in the form that a block of type form has in the document of an app, but without its place, id, type and table. presets are written with every entry and cannot be filled in. Whoever sees the base can read them here, a page never shows them.",
});
const basePageFormSchema = z.object({
  id: z.uuid().meta({
    description: 'For form in the block: ::form{base="<baseId>" form="<id>"}.',
  }),
  baseId: z.uuid(),
  tableId: z
    .uuid()
    .meta({ description: "Where every sent form adds an entry." }),
  ofPage: z.boolean().meta({
    description:
      "Whether it was made for this page. false: it came with a copied block, and changing it makes a new one.",
  }),
  settings,
  version: z.int().meta({ description: "Needed to change the form." }),
});
const openedSchema = basePageFormSchema.extend({
  opened: z
    .object({
      title: z.string().optional(),
      thanks: z.string().optional(),
      fields: z.array(formFieldSchema),
      closed: z.boolean().optional().meta({
        description:
          "true: nobody can send it right now, because the table demands a field that it neither asks for nor presets.",
      }),
    })
    .nullable()
    .meta({
      description:
        "What there is to fill in now, without fields that are gone. null when none is left or a fixed value does not fit its field any more, nobody can send it then.",
    }),
  gaps: z.array(appGapSchema.omit({ pageId: true, blockId: true })).meta({
    description: "What the table no longer offers of the settings.",
  }),
});

export const basePageFormParamsSchema = pageParamsSchema.extend({
  formId: z.uuid(),
});
export const basePageFormCreationSchema = z.strictObject({
  baseId: z.uuid(),
  tableId: z.uuid(),
  settings,
});
export const basePageFormChangeSchema = z.strictObject({
  version: versionField,
  settings,
});

const PAGE_FORMS = "/api/v1/pages/{pageId}/base-forms";
const PAGE_FORM = `${PAGE_FORMS}/{formId}`;
const RIGHTS = `Needs the permission to edit in the place of the page and to see the base. ${NOT_LOCKED}`;

export const basePageFormEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: PAGE_FORMS,
    summary: "Make a form over a table for one place on a page",
    description: `${RIGHTS} It stands in no list of the base and gives nobody access to it. A block shows it when its content names it: write ::form{base="<baseId>" form="<id>"} on a line of its own with PUT or POST /api/v1/pages/{pageId}/content. A page keeps at most ${MAX_PAGE_FORMS} of them, also those that no block names any more, because undoing and earlier versions bring them back.`,
    params: pageParamsSchema,
    body: basePageFormCreationSchema,
    responses: { 201: basePageFormSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: PAGE_FORM,
    summary: "A form that a block of a page shows",
    description:
      "For whoever sees the page and the base. The stored settings and, in opened, what of them there is to fill in now.",
    params: basePageFormParamsSchema,
    responses: { 200: openedSchema },
  },
  {
    method: "PATCH",
    path: PAGE_FORM,
    summary: "Change a form that a block of a page shows",
    description: `${RIGHTS} settings takes the place of all that was there. The table stays, for another one make a new form. With ofPage false nothing of the form changes, because the page it comes from still shows it: the answer is 201 with a new one, whose id the block has to name then.`,
    params: basePageFormParamsSchema,
    body: basePageFormChangeSchema,
    responses: { 200: basePageFormSchema, 201: basePageFormSchema },
    versioned: true,
  },
  {
    method: "POST",
    path: `${PAGE_FORM}/submissions`,
    summary: "Send a form of a page",
    description: `Adds an entry to the table of the form. Needs to see the page and the permission to edit in the base, 409 base_archived for an archived one. ${BASE_NOT_PROTECTED} Values are checked as in the table, and a person can only be the own account. Any field that the form does not ask for is refused, also one that it presets. 409 form_unavailable when the table takes no entry of this form, whatever is filled in. A repeated request adds nothing more.`,
    params: basePageFormParamsSchema,
    body: appFormSchema,
    responses: { 204: null },
    errors: [409],
  },
];
