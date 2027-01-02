import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/app/_ui/page-header";
import { SearchView } from "@/app/_ui/search/search-view";
import { requireSession } from "@/lib/auth/page";
import { TRASH_PATH } from "@/lib/auth/routes";
import { currentActor } from "../own-workspaces";
import { loadHits } from "../suche/data";
import { toSearchParams } from "@/app/_ui/display-options";
import { moreTrashAction } from "./actions";
import { trashActions } from "./trash-actions";

export const metadata: Metadata = { title: "Papierkorb – Qatlas One" };

export default async function TrashPage({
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
    true,
  );
  return (
    <main className="flex min-w-0 flex-col md:min-h-[calc(100dvh-var(--top-bar)-0.625rem)]">
      <SearchView
        path={TRASH_PATH}
        loaded={state}
        counts={counts!}
        load={moreTrashAction}
        trashActions={trashActions}
        title={<PageHeader title="Papierkorb" />}
        {...found}
      />
    </main>
  );
}
