import { EmptyState } from "@/app/_ui/empty-state";
import { GapList } from "@/app/_ui/apps/gap-list";
import { gapNotes } from "@/app/_ui/apps/gap-notes";
import { OpenedPage } from "./opened-page";
import { requireAppPage } from "./opened";

type Address = { id: string; appId: string; pageId?: string };

export async function appMetadata({ id, appId, pageId }: Address) {
  const { app, page } = await requireAppPage(id, appId, pageId);
  return { title: page ? `${page.name} – ${app.name}` : app.name };
}

/** One page of the app, and for whoever manages its base what is missing in it. */
export async function AppScreen({ id, appId, pageId }: Address) {
  const { app, page, account, readOrigin } = await requireAppPage(
    id,
    appId,
    pageId,
  );
  const { published } = (await readOrigin()) ?? {};
  return (
    <>
      {published && <GapList notes={gapNotes(published)} />}
      <h1 className="text-[1.375rem] leading-7 font-semibold wrap-anywhere">
        {page?.name ?? app.name}
      </h1>
      {page ? (
        <OpenedPage
          key={page.id}
          appId={app.id}
          page={page}
          fields={app.fields}
          account={account}
        />
      ) : (
        <EmptyState title="Noch keine Seiten">
          Diese App zeigt dir noch nichts.
        </EmptyState>
      )}
    </>
  );
}
