"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { findAppsForPage, type AppHit } from "@/lib/apps/on-page";
import { getSessionActor } from "@/lib/auth/access";

/** The apps that a page can show. Null when the account does not see the page. */
export async function findAppsAction(
  pageId: string,
  text: string,
): Promise<AppHit[] | null> {
  const actor = await getSessionActor(await headers());
  const asked = z.tuple([z.uuid(), z.string().max(500)]);
  const { success, data } = asked.safeParse([pageId, text]);
  return actor && success ? findAppsForPage(actor, ...data) : null;
}
