import { notFound } from "next/navigation";
import { EmptyState } from "@/app/_ui/empty-state";
import { requireAppEditor } from "../bearbeiten/edited";
import { OpenedDraftPage } from "./opened-draft-page";

/** One page of the stored draft, the first one without an id. 404 for whoever does not manage the base. */
export async function DraftScreen({
  id,
  appId,
  pageId,
}: {
  id: string;
  appId: string;
  pageId?: string;
}) {
  const { opened } = await requireAppEditor(id, appId);
  const { app, draft } = opened;
  const page = pageId
    ? draft.pages.find((one) => one.id === pageId)
    : (draft.pages[0] ?? null);
  if (page === undefined) notFound();
  return (
    <>
      <h1 className="text-[1.375rem] leading-7 font-semibold wrap-anywhere">
        {page?.name ?? app.name}
      </h1>
      {page ? (
        <OpenedDraftPage
          key={page.id}
          workspaceId={id}
          appId={appId}
          page={page}
          fields={draft.fields}
          timeZone={draft.timeZone}
        />
      ) : (
        <EmptyState title="Noch keine Seiten">
          Der Entwurf hat noch keine Seite.
        </EmptyState>
      )}
    </>
  );
}
