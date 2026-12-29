import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { lockWritable, type Locked } from "./content-write";
import { UUID } from "./read";
import { REVIEW_DAYS, type PageReview, type ReviewDays } from "./review-rules";
import { pageReviewSql } from "./review-sql";
import { recordPage, type PageRefusal } from "./write";

/**
 * When a page is to be checked again and by whom. Whoever may change the page sets it and says that it was
 * checked. It has a version of its own, so that changes at the same time do not overwrite each other. Who is told
 * and when is in app.tell_page_reviews.
 */

async function selectReview(
  client: PoolClient,
  pageId: string,
): Promise<PageReview | null> {
  const { rows } = await client.query<{
    review: PageReview | null;
    version: number;
  }>(
    `SELECT ${pageReviewSql} AS review,
            COALESCE((SELECT r.version FROM page_review r WHERE r.page_id = p.id), 0) AS version
       FROM page p
      WHERE p.id = $1 AND p.place_id IN (SELECT app.places_with_permission('project.view'))`,
    [pageId],
  );
  if (!rows[0]) return null;
  const { review, version } = rows[0];
  return (
    review ?? {
      version,
      days: null,
      dueOn: null,
      isDue: false,
      responsible: null,
    }
  );
}

/** For whoever sees the page in its place, null for anybody else. */
export function getPageReview(
  actor: Actor,
  pageId: string,
): Promise<PageReview | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) => selectReview(client, pageId));
}

export type ReviewRefusal =
  | { status: "not_found" | "forbidden" }
  | Locked
  | PageRefusal
  | VersionConflict;
type Changed = { status: "changed"; review: PageReview };
export type SetPageReviewResult = Changed | ReviewRefusal;

/** As it is stored. */
type Review = {
  days: ReviewDays | null;
  /** The day from which it runs, null without one it is due on. */
  since: string | null;
  dueOn: string | null;
  responsibleId: string | null;
};
const NEVER: Review = {
  days: null,
  since: null,
  dueOn: null,
  responsibleId: null,
};

const invalid = (field: string, message: string): PageRefusal => ({
  status: "invalid",
  field,
  message,
});
const NOT_AHEAD = invalid("dueOn", "The day has to lie ahead.");
const UNKNOWN_PERSON = invalid(
  "responsibleId",
  "Not a person who sees the page in its place.",
);

/** Both days as YYYY-MM-DD. */
function daysAfter(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const periodFrom = (today: string, days: ReviewDays) => ({
  days,
  since: today,
  dueOn: daysAfter(today, days),
});

/** What day it is for the account, and whether it sees the page in its place. */
async function selectReviewer(
  client: PoolClient,
  pageId: string,
  accountId: string | null,
): Promise<{ today: string; sees: boolean }> {
  const { rows } = await client.query<{ today: string; sees: boolean }>(
    "SELECT to_char(today, 'YYYY-MM-DD') AS today, sees FROM app.page_reviewer($1, $2)",
    [pageId, accountId],
  );
  return rows[0]!;
}

/** Checks right and version, stores what `decide` makes of the review and tells the others of a change. */
function changeReview<T extends { status: string }>(
  actor: Actor,
  pageId: string,
  version: number,
  decide: (
    client: PoolClient,
    before: Review,
  ) => Promise<Review | PageRefusal | T>,
): Promise<SetPageReviewResult | T> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<SetPageReviewResult | T>(actor, async (client) => {
    const access = await lockWritable(client, pageId);
    if (access.status !== "ok") return access;
    const { workspaceId, placeId } = access;
    // Without anything set it counts as version 0, like none at all.
    await client.query(
      "INSERT INTO page_review (page_id, workspace_id) VALUES ($1, $2) ON CONFLICT (page_id) DO NOTHING",
      [pageId, workspaceId],
    );
    const { rows } = await client.query<Review & { version: number }>(
      `SELECT version, days, to_char(since, 'YYYY-MM-DD') AS since, to_char(due_on, 'YYYY-MM-DD') AS "dueOn",
              responsible_id AS "responsibleId"
         FROM page_review WHERE page_id = $1 FOR UPDATE`,
      [pageId],
    );
    const { version: currentVersion, ...before } = rows[0]!;
    if (currentVersion !== version) {
      return { status: "version_conflict", currentVersion };
    }
    const wanted = await decide(client, before);
    if ("status" in wanted) return wanted;
    // Counts a version only when something changes.
    await client.query(
      `UPDATE page_review SET days = $2, since = $3, due_on = $4, responsible_id = $5 WHERE page_id = $1`,
      [pageId, wanted.days, wanted.since, wanted.dueOn, wanted.responsibleId],
    );
    const review = (await selectReview(client, pageId))!;
    if (review.version !== version) {
      await recordPage(client, workspaceId, placeId, pageId);
    }
    return { status: "changed", review };
  });
}

/**
 * Sets when the page is to be checked again, by whom, or both. What is not given stays as it is, and what is set
 * already changes nothing: a period only begins anew with checkPageReview. Whoever sets it first is responsible
 * unless somebody else is named, who has to see the page in its place.
 */
export function setPageReview(
  actor: Actor,
  pageId: string,
  change: {
    /** The one of the review that the change is based on. */
    version: number;
    days?: ReviewDays;
    /** YYYY-MM-DD, null ends it. Not together with days. */
    dueOn?: string | null;
    responsibleId?: string;
  },
): Promise<SetPageReviewResult> {
  const { version, days, dueOn } = change;
  const named = change.responsibleId?.toLowerCase();
  return changeReview<never>(actor, pageId, version, async (client, before) => {
    if (days !== undefined && dueOn !== undefined) {
      return invalid("dueOn", "Send either 'days' or 'dueOn'.");
    }
    if (days === undefined && !(dueOn === undefined ? before.dueOn : dueOn)) {
      return named
        ? invalid(
            "responsibleId",
            "Nobody is responsible for a page that is not to be checked again.",
          )
        : NEVER;
    }
    const responsibleId = named ?? before.responsibleId ?? actor.accountId;
    if (!UUID.test(responsibleId)) return UNKNOWN_PERSON;
    const { today, sees } = await selectReviewer(client, pageId, responsibleId);
    if (responsibleId !== before.responsibleId && !sees) return UNKNOWN_PERSON;
    if (days !== undefined && days !== before.days) {
      return { ...periodFrom(today, days), responsibleId };
    }
    if (dueOn && (before.days || dueOn !== before.dueOn)) {
      return dueOn > today
        ? { days: null, since: today, dueOn, responsibleId }
        : NOT_AHEAD;
    }
    return { ...before, responsibleId };
  });
}

/** Of these pages those that are to be checked and that the actor may change, with their period. */
export function listCheckablePages(
  actor: Actor,
  pageIds: string[],
): Promise<Map<string, ReviewDays | null>> {
  if (pageIds.length === 0) return Promise.resolve(new Map());
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      id: string;
      days: ReviewDays | null;
    }>(
      `SELECT p.id, r.days FROM page p JOIN page_review r ON r.page_id = p.id
        WHERE p.id = ANY ($1::uuid[]) AND r.due_on IS NOT NULL AND p.deleted_at IS NULL
          AND p.protection <> 'locked' AND app.may_change_page(p.id)
          AND p.place_id IN (SELECT app.places_with_permission('project.edit'))`,
      [pageIds],
    );
    return new Map(rows.map(({ id, days }) => [id, days]));
  });
}

/** `no_review`: nobody is to check the page. */
export type CheckPageReviewResult =
  SetPageReviewResult | { status: "no_review" };

/**
 * Notes that the page was checked. A period begins anew today. After a day that somebody named the next one has to
 * come along, null for none. What the actor was told of it is read then.
 */
export function checkPageReview(
  actor: Actor,
  pageId: string,
  { version, dueOn }: { version: number; dueOn?: string | null },
): Promise<CheckPageReviewResult> {
  return changeReview<{ status: "no_review" }>(
    actor,
    pageId,
    version,
    async (client, before) => {
      const { days, responsibleId } = before;
      if (before.dueOn === null) return { status: "no_review" };
      if (days !== null && dueOn !== undefined) {
        return invalid("dueOn", "The period says when it is due next.");
      }
      if (days === null && dueOn === undefined) {
        return invalid("dueOn", "Send the next day, or null for none.");
      }
      const { today } = await selectReviewer(client, pageId, responsibleId);
      if (dueOn && dueOn <= today) return NOT_AHEAD;
      await client.query(
        `UPDATE notification SET read_at = now()
          WHERE account_id = $1 AND review_page_id = $2 AND read_at IS NULL`,
        [actor.accountId, pageId],
      );
      if (days !== null) return { ...periodFrom(today, days), responsibleId };
      return dueOn ? { days, since: today, dueOn, responsibleId } : NEVER;
    },
  );
}

/**
 * Gives a page that was just created the review it had elsewhere, within its transaction. The actor is responsible
 * unless it is an agent of the workspace, and the day may have passed.
 */
export async function addPageReview(
  actor: Actor,
  pageId: string,
  { dueOn, ...review }: { days: number | null; dueOn: string },
): Promise<void> {
  // One that this version does not know becomes a day of its own.
  const days = REVIEW_DAYS.find((known) => known === review.days) ?? null;
  await changeReview<never>(actor, pageId, 0, async (client) => {
    const { today, sees } = await selectReviewer(
      client,
      pageId,
      actor.accountId,
    );
    return {
      days,
      since: days ? daysAfter(dueOn, -days) : today,
      dueOn,
      responsibleId: sees ? actor.accountId : null,
    };
  });
}
