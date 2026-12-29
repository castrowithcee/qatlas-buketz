"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { WATCHED_KINDS } from "@/lib/notifications/rules";
import {
  findPeople,
  NO_PEOPLE,
  PEOPLE_PLACES_MAX,
  PEOPLE_TEXT_MAX_LENGTH,
  RECENT_PEOPLE_MAX,
  type PeopleCursor,
  type PeoplePage,
  type PeopleScope,
} from "@/lib/people";

/** How many a choice shows before somebody types on or asks for more. */
const SHOWN = 20;

const id = z.guid();
const at = z.union([
  z.strictObject({ placeIds: z.array(id).max(PEOPLE_PLACES_MAX) }),
  z.strictObject({ projectId: id, taskId: id }),
]);
const SCOPE = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("viewers"), at }),
  z.object({ kind: z.literal("assignees"), at }),
  z.object({
    kind: z.literal("mentionable"),
    at: z.object({ kind: z.enum(WATCHED_KINDS), id }),
  }),
  z.object({ kind: z.literal("project_lead"), projectId: id }),
  z.object({ kind: z.literal("project_filter"), workspaceId: id }),
  z.object({ kind: z.literal("my_tasks_filter"), workspaceId: id }),
  z.object({ kind: z.literal("search_filter") }),
  z.object({ kind: z.literal("base_history"), baseId: id }),
  z.object({ kind: z.literal("place_access"), placeId: id }),
  z.object({ kind: z.literal("page_share"), pageId: id }),
  z.object({ kind: z.literal("page_editors"), pageId: id }),
  z.object({ kind: z.literal("base_editors"), baseId: id }),
  z.object({ kind: z.literal("group_member"), groupId: id }),
  z.object({ kind: z.literal("group_lead"), groupId: id }),
  z.object({ kind: z.literal("app_access"), baseId: id, appId: id }),
  z.object({ kind: z.literal("app_eyes"), appId: id }),
  z.object({ kind: z.literal("handover"), workspaceId: id }),
  z.object({
    kind: z.literal("chat_channel"),
    workspaceId: id,
    channelId: id,
  }),
  z.object({
    kind: z.literal("chat_member"),
    workspaceId: id,
    channelId: id,
  }),
  z.object({ kind: z.literal("chat_direct"), workspaceId: id }),
  z.object({ kind: z.literal("inspection"), workspaceId: id }),
]) satisfies z.ZodType<PeopleScope>;
const INPUT = z.object({
  text: z.string().max(PEOPLE_TEXT_MAX_LENGTH).default(""),
  recent: z.array(id).max(RECENT_PEOPLE_MAX).default([]),
  after: z
    .object({
      rank: z.int32(),
      name: z
        .string()
        .max(2000)
        .refine((name) => !name.includes("\0")),
      id,
    })
    .nullable()
    .default(null),
});

/**
 * Whom a choice offers: the best matches of what was typed, without a text the account itself and those
 * chosen last. Nobody for whoever may not choose there.
 */
export async function findPeopleAction(
  scope: PeopleScope,
  input: { text?: string; recent?: string[]; after?: PeopleCursor | null } = {},
): Promise<PeoplePage> {
  const actor = await getSessionActor(await headers());
  const where = SCOPE.safeParse(scope);
  const asked = INPUT.safeParse(input);
  if (!actor || !where.success || !asked.success) return NO_PEOPLE;
  const page = await findPeople(actor, where.data, {
    ...asked.data,
    limit: SHOWN,
  });
  return page ?? NO_PEOPLE;
}
