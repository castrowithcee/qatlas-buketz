import { z } from "zod";
import { MAX_FORM_CHOICES } from "@/lib/apps/format";
import type { Endpoint } from "../contract";
import { valueField } from "../custom-fields";
import {
  appBlockEntryParamsSchema,
  appBlockParamsSchema,
  appButtonRunParamsSchema,
  appPageButtonRunParamsSchema,
  wantedText,
} from "./app-entries";
import { buttonRunSchema, pressedSchema } from "./base-buttons";

/** Sending the forms of an app and pressing its buttons, for those who use it. Part of the area of the bases. */

export const appFormSchema = z.strictObject({
  values: z.record(z.uuid(), valueField).meta({
    description:
      "By fieldId of the fields of the form: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids, of a link a list of entry ids. A field that is not named gets the default of its table, one that is null stays empty.",
  }),
});
export const appChoiceParamsSchema = appBlockParamsSchema.extend({
  fieldId: z.uuid(),
});
export const appChoiceQuerySchema = z.strictObject({
  q: wantedText.meta({
    description:
      "Only entries with this text in their name, regardless of case.",
  }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_FORM_CHOICES)
    .default(MAX_FORM_CHOICES)
    .meta({ description: `1 to ${MAX_FORM_CHOICES}.` }),
});

const BLOCK = "/api/v1/apps/{appId}/pages/{pageId}/blocks/{blockId}";
const PRESS = `${BLOCK}/entries/{entryId}`;
const EDIT =
  "Needs access to edit in the app and no right in its base. 403 for whoever only reads there, in an archived base too. 404 for a block that is unknown or held back, always the same.";

export const appFormEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: `${BLOCK}/submissions`,
    summary: "Send a form of an app",
    description: `Of a block of type form. Adds an entry to the table of the form. ${EDIT} Values are checked as in the table, and a person can only be the own account. Any field that the form does not ask for is refused, whether it exists or not. The answer only says that it was sent. 409 form_unavailable when the table takes no entry of this form, whatever is filled in: such a form is marked as closed in the app. A repeated request adds nothing more.`,
    params: appBlockParamsSchema,
    body: appFormSchema,
    responses: { 204: null },
    errors: [409],
  },
  {
    method: "GET",
    path: `${BLOCK}/fields/{fieldId}/choices`,
    summary: "What a link in a form of an app can be set to",
    description: `Of a field of type link that the form asks for: the entries of the table that it leads to, by their name alone and in their order, one of exactly the text in q first. Without those that take only one link and have it. ${EDIT}`,
    params: appChoiceParamsSchema,
    query: appChoiceQuerySchema,
    responses: {
      200: z.object({
        data: z.array(
          z.object({
            id: z.uuid(),
            name: z
              .string()
              .nullable()
              .meta({ description: "As text, null when it is empty." }),
          }),
        ),
        more: z.boolean().meta({
          description: "true: there are others, which a text in q finds.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: `${PRESS}/press`,
    summary: "Press a button of an app",
    description: `Of a block of type button on a page of kind list, for an entry that this shows to the account, 404 for any other, whether it exists or not. ${EDIT} Queues the rule of the button for this entry, which then acts for the account of the rule. While one for the same rule and entry waits, or for five seconds after a press, the answer is that run. With a rule that is switched off, rests or cannot act 409 button_unavailable.`,
    params: appBlockEntryParamsSchema,
    responses: { 200: pressedSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${PRESS}/runs/{runId}`,
    summary: "What became of a press in an app",
    description:
      "Only for a run that a press of this account was answered with. Every other one is 404, and so is this one once the account may not edit in the app any more or the list of the page does not show it the entry.",
    params: appButtonRunParamsSchema,
    responses: { 200: buttonRunSchema },
  },
  {
    method: "POST",
    path: `${BLOCK}/press`,
    summary: "Press a button of an app that has its own entry",
    description: `Of a block of type button on a page of kind free, 404 on one of kind list. ${EDIT} Queues the rule of the button for the entry that the app names for it, which is told nobody. All else is as for a button with a chosen entry, 409 button_unavailable too.`,
    params: appBlockParamsSchema,
    responses: { 200: pressedSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${BLOCK}/runs/{runId}`,
    summary: "What became of a press of a button with its own entry",
    description:
      "Only for a run that a press of this account was answered with. Every other one is 404, and so is this one once the account may not edit in the app any more or the button is not there.",
    params: appPageButtonRunParamsSchema,
    responses: { 200: buttonRunSchema },
  },
];
