import type { Metadata } from "next";
import { appDeviceMetadata, AppManifestLink } from "@/app/_ui/apps/device";
import { EmptyState } from "@/app/_ui/empty-state";
import { requirePublicPage } from "./opened";
import { PublicPage } from "./public-page";

type Address = { adresse: string; pageId?: string };

export async function publicAppMetadata(at: Address): Promise<Metadata> {
  const { app, page } = await requirePublicPage(at);
  return {
    title: page ? `${page.name} – ${app.name}` : app.name,
    robots: { index: false, follow: false },
    ...appDeviceMetadata(app.address, app.name),
  };
}

/** One page of a public app, without a word about what somebody with access finds there besides. */
export async function PublicAppScreen(at: Address) {
  const { app, page } = await requirePublicPage(at);
  return (
    <>
      <AppManifestLink address={app.address} />
      <h1 className="text-[1.375rem] leading-7 font-semibold wrap-anywhere">
        {page?.name ?? app.name}
      </h1>
      {page ? (
        <>
          <noscript>
            <p className="bg-notice-soft rounded-box p-3 text-sm">
              Diese App braucht JavaScript. Schalte es im Browser ein und lade
              die Seite neu, dann erscheinen die Einträge und du kannst
              Formulare absenden.
            </p>
          </noscript>
          <PublicPage
            key={page.id}
            app={{ id: app.id, address: app.address }}
            page={page}
            fields={app.fields}
            timeZone={app.timeZone}
          />
        </>
      ) : (
        <EmptyState title="Noch keine Seiten">
          Diese App zeigt ohne Konto noch nichts.
        </EmptyState>
      )}
    </>
  );
}
