import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { PageHeader } from "@/app/_ui/page-header";
import { SearchView } from "@/app/_ui/search/search-view";
import { requireSession } from "@/lib/auth/page";
import { TRASH_PATH } from "@/lib/auth/routes";
import { listOwnWorkspaces } from "@/lib/workspaces";
import { currentActor } from "../own-workspaces";
import { fieldTrashPage } from "../workspaces/[id]/felder/field-trash-data";
import { FieldTrashList } from "../workspaces/[id]/felder/field-trash-list";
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
  // Fields are no hits of the search, so they stand below it, per workspace.
  const fields = await Promise.all(
    (await listOwnWorkspaces(await headers())).map(async ({ id, name }) => ({
      id,
      name,
      first: await fieldTrashPage(actor, id, null, null),
    })),
  );
  return (
    <main className="flex min-w-0 flex-col md:min-h-[calc(100dvh-var(--top-bar)-0.625rem)]">
      <SearchView
        path={TRASH_PATH}
        loaded={state}
        counts={counts!}
        load={moreTrashAction}
        trashActions={trashActions}
        hasMoreBelow={fields.some(({ first }) => first?.items.length)}
        title={<PageHeader title="Papierkorb" />}
        {...found}
      />
      <div className="flex flex-col gap-4 px-4 pb-6 empty:hidden md:px-6">
        {fields.map(
          ({ id, name, first }) =>
            first && (
              <FieldTrashList
                key={id}
                heading={`Gelöschte Felder in ${name}`}
                workspaceId={id}
                projectId={null}
                first={first}
              />
            ),
        )}
      </div>
    </main>
  );
}
