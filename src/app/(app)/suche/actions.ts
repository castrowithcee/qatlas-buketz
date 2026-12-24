"use server";

import type { HitPage } from "@/app/_ui/search/search-results";
import { currentActor } from "../own-workspaces";
import { loadHits } from "./data";

/** More hits of the search with this query; null when they cannot be read. */
export async function moreHitsAction(
  query: string,
  after: string,
): Promise<HitPage | null> {
  const actor = await currentActor();
  if (!actor) return null;
  const { first } = await loadHits(
    actor,
    new URLSearchParams(String(query)),
    String(after),
  );
  return first;
}
