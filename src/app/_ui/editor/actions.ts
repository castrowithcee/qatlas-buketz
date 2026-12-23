"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { readTargetTitles } from "@/lib/pages";
import { REFERENCE_KINDS } from "@/lib/pages/format/types";
import { MAX_TITLES, type LoadTitles } from "./titles";

const TARGETS = z
  .array(
    z.object({
      kind: z.enum([...REFERENCE_KINDS, "database", "account"]),
      id: z.string().max(64),
    }),
  )
  .max(MAX_TITLES);

/** Titles of those objects that the account may see from this page. */
export async function loadTitlesAction(
  pageId: string,
  targets: Parameters<LoadTitles>[0],
): ReturnType<LoadTitles> {
  const actor = await getSessionActor(await headers());
  const asked = TARGETS.safeParse(targets);
  if (!actor || !asked.success) return [];
  return readTargetTitles(actor, String(pageId), asked.data);
}
