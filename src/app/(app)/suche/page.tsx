import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { trashActions } from "@/app/(app)/papierkorb/trash-actions";
import { SearchView } from "@/app/_ui/search/search-view";
import { requireSession } from "@/lib/auth/page";
import { SEARCH_PATH } from "@/lib/auth/routes";
import { currentActor } from "../own-workspaces";
import { toSearchParams } from "../workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import { moreHitsAction } from "./actions";
import { loadHits } from "./data";

export const metadata: Metadata = { title: "Suche – Buketz" };

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  const { state, counts, ...found } = await loadHits(
    actor,
    toSearchParams(await searchParams),
    null,
  );
  return (
    <SearchView
      path={SEARCH_PATH}
      loaded={state}
      counts={counts!}
      load={moreHitsAction}
      trashActions={trashActions}
      {...found}
    />
  );
}
