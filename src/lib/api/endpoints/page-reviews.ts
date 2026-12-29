import { z } from "zod";
import { REVIEW_DAYS } from "@/lib/pages/review-rules";
import type { Endpoint } from "../contract";

/** When a page is to be checked again. */

const reviewVersion = z.int().min(0).max(999_999_999).optional().meta({
  description:
    "The version of the review this change is based on, 0 while nothing was ever set. Not that of the page. Required here or in If-Match.",
});
const reviewShape = {
  version: z.int().meta({
    description:
      "Of the review alone, needed to change it. 0 while nothing was ever set.",
  }),
  days: z
    .literal([...REVIEW_DAYS])
    .nullable()
    .meta({
      description:
        "The period in days that begins anew with each check, null for a day that somebody named.",
    }),
  dueOn: z.string().nullable().meta({
    description:
      "The day on which it is to be checked again, YYYY-MM-DD in the time zone of the responsible person. null while nobody is to check it.",
  }),
  isDue: z.boolean().meta({ description: "Whether that day has come." }),
  responsible: z
    .object({
      id: z.uuid(),
      name: z.string(),
      hasAccess: z.boolean().meta({
        description:
          "Whether that person sees the page now. If not, those who manage its place are told instead.",
      }),
    })
    .nullable()
    .meta({
      description:
        "Who is told, null without a day and when the account is gone.",
    }),
};
export const pageReviewSchema = z.object(reviewShape);

export const pageReviewChangeSchema = z
  .strictObject({
    version: reviewVersion,
    days: reviewShape.days.unwrap().optional().meta({
      description:
        "A period that begins today. The one that is set already does not begin anew.",
    }),
    dueOn: z.iso.date().nullable().optional().meta({
      description:
        "A day ahead instead of a period, null when the page is not to be checked again.",
    }),
    responsibleId: z.uuid().optional().meta({
      description:
        "Somebody who sees the page in its place. Without it the one it is stays, at first the account itself. An agent of the workspace has to name a person at first.",
    }),
  })
  .refine(
    ({ days, dueOn, responsibleId }) =>
      days !== undefined || dueOn !== undefined || responsibleId !== undefined,
    "Send 'days', 'dueOn' or 'responsibleId'.",
  )
  .refine(
    ({ days, dueOn }) => days === undefined || dueOn === undefined,
    "Send either 'days' or 'dueOn'.",
  );
export const pageReviewCheckSchema = z.strictObject({
  version: reviewVersion,
  dueOn: z.iso.date().nullable().optional().meta({
    description:
      "Needed for a page without a period: the next day, which lies ahead, or null when it is not to be checked again. Refused for one with a period.",
  }),
});

/** The rest comes with the contract of pages, which imports this module. */
export function pageReviewEndpoints(
  page: string,
  params: z.ZodObject,
  notLocked: string,
): Endpoint[] {
  const review = `${page}/review`;
  const rights = `Needs the permission to edit in the place of the page. ${notLocked}`;
  return [
    {
      method: "GET",
      path: review,
      summary: "When a page is to be checked again",
      description:
        "And by whom. For everybody who may see its place. GET of the page has the same as its field review, null while nobody is to check it.",
      params,
      responses: { 200: pageReviewSchema },
    },
    {
      method: "PATCH",
      path: review,
      summary: "Set when a page is to be checked again",
      description: `After a period, on a day or not at all, and who is responsible. What is not sent stays, and what is set already changes nothing. The responsible person gets the notification page_review on that day, and also a week before when it lies more than 14 days ahead. ${rights} It is no version of the page, the changes of the workspace name the page all the same. Returns the review.`,
      params,
      body: pageReviewChangeSchema,
      responses: { 200: pageReviewSchema },
      versioned: true,
    },
    {
      method: "POST",
      path: `${review}/check`,
      summary: "Tell that a page was checked",
      description: `Its period begins anew today, or the day that is sent is the next one. What the account was told of it is read then. ${rights} 409 for a page that nobody is to check. Returns the review.`,
      params,
      body: pageReviewCheckSchema,
      responses: { 200: pageReviewSchema },
      versioned: true,
    },
  ];
}
