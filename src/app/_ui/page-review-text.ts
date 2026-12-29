import type { PageReview } from "@/lib/pages/review-rules";
import type { ReviewAnswer } from "./page-review-actions";

export const NO_REVIEW_ANSWER: ReviewAnswer = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und deine Anmeldung und versuche es erneut.",
};

const DAY_MS = 86_400_000;
/** Above so many days ahead there is a hint a week before as well, see app.tell_page_reviews. */
const EARLY_HINT_DAYS = 14;

/** What to say after the review was set: who hears of it and when. */
export function reviewSaid(review: PageReview, accountId: string): string {
  const { dueOn, days, responsible } = review;
  if (!dueOn) return "Diese Seite wird nicht mehr zur Prüfung vorgelegt.";
  const ahead =
    days ??
    (Date.parse(dueOn) - Date.parse(new Date().toISOString().slice(0, 10))) /
      DAY_MS;
  const when =
    ahead > EARLY_HINT_DAYS
      ? "eine Woche vorher und am Tag selbst"
      : "am Tag der Fälligkeit";
  const who = !responsible?.hasAccess
    ? "Die Verwalter bekommen"
    : responsible.id === accountId
      ? "Du bekommst"
      : `${responsible.name} bekommt`;
  return `${who} ${when} einen Hinweis.`;
}
