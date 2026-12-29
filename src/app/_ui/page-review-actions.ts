"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  checkPageReview,
  getPageReview,
  REVIEW_DAYS,
  setPageReview,
  type CheckPageReviewResult,
  type PageReview,
} from "@/lib/pages";
import { GONE, INCOMPLETE, LOCKED, READ_ONLY, RESTRICTED } from "./page-value";

export type ReviewAnswer =
  | { status: "done"; review: PageReview }
  | { status: "refused"; message: string };

const DAY = z.iso.date().nullable();
const BASE = z
  .object({
    days: z.number().nullable(),
    dueOn: DAY,
    responsibleId: z.string().nullable(),
  })
  .partial();
const PAGE = { pageId: z.guid(), base: BASE };
const SET = z.object({
  ...PAGE,
  change: z.object({
    days: z.literal(REVIEW_DAYS).optional(),
    dueOn: DAY.optional(),
    responsibleId: z.string().optional(),
  }),
});
const CHECK = z.object({ ...PAGE, dueOn: DAY.optional() });

const CHANGED =
  "Jemand anders hat die Frist inzwischen geändert. Es gilt jetzt der neue Stand. Wähle erneut, wenn du sie noch ändern willst.";

const refused = (message: string): ReviewAnswer => ({
  status: "refused",
  message,
});

/** Against what the person saw: a change of somebody else to one of those values stands against theirs. */
async function apply(
  pageId: string,
  base: z.infer<typeof BASE>,
  operate: (actor: Actor, version: number) => Promise<CheckPageReviewResult>,
): Promise<ReviewAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const now = await getPageReview(actor, pageId);
  if (!now) return refused(GONE);
  const current = {
    days: now.days,
    dueOn: now.dueOn,
    responsibleId: now.responsible?.id ?? null,
  };
  const isStale = Object.entries(base).some(
    ([key, value]) => current[key as keyof typeof current] !== value,
  );
  const result = isStale
    ? { status: "version_conflict" as const }
    : await operate(actor, now.version);
  // Also after a refusal, so that the page shows what holds now.
  refresh();
  switch (result.status) {
    case "changed":
      return { status: "done", review: result.review };
    case "version_conflict":
      return refused(CHANGED);
    case "invalid":
      return refused(
        result.field === "responsibleId"
          ? "Diese Person sieht die Seite nicht."
          : "Das Datum muss in der Zukunft liegen.",
      );
    case "no_review":
      return refused("Für diese Seite ist keine Prüfung mehr vorgesehen.");
    case "restricted":
      return refused(RESTRICTED);
    case "locked":
      return refused(LOCKED);
    case "forbidden":
      return refused(READ_ONLY);
    default:
      return refused(GONE);
  }
}

export async function setPageReviewAction(
  input: z.input<typeof SET>,
): Promise<ReviewAnswer> {
  const parsed = SET.safeParse(input);
  if (!parsed.success) return refused(INCOMPLETE);
  const { pageId, base, change } = parsed.data;
  return apply(pageId, base, (actor, version) =>
    setPageReview(actor, pageId, { version, ...change }),
  );
}

/** `dueOn`: the next day after one that somebody named, null for none. */
export async function checkPageReviewAction(
  input: z.input<typeof CHECK>,
): Promise<ReviewAnswer> {
  const parsed = CHECK.safeParse(input);
  if (!parsed.success) return refused(INCOMPLETE);
  const { pageId, base, dueOn } = parsed.data;
  return apply(pageId, base, (actor, version) =>
    checkPageReview(actor, pageId, { version, dueOn }),
  );
}
