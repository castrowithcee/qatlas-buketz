import type { Metadata } from "next";
import { appDeviceMetadata, AppManifestLink } from "@/app/_ui/apps/device";
import { EmptyState } from "@/app/_ui/empty-state";
import { GapList } from "@/app/_ui/apps/gap-list";
import { gapNotes } from "@/app/_ui/apps/gap-notes";
import { OpenedPage, OpenedPageAs } from "./opened-page";
import { requireAppPage, requireAppPageAs } from "./opened";

type Address = { adresse: string; pageId?: string };
type AddressAs = {
  id: string;
  appId: string;
  personId: string;
  pageId?: string;
};

export async function appMetadata({
  adresse,
  pageId,
}: Address): Promise<Metadata> {
  const { app, address, page } = await requireAppPage(adresse, pageId);
  return {
    title: page ? `${page.name} – ${app.name}` : app.name,
    ...appDeviceMetadata(address, app.name),
  };
}

export async function appAsMetadata(address: AddressAs) {
  const { id, appId, personId, pageId } = address;
  const found = await requireAppPageAs(id, appId, personId, pageId);
  const { app, person, page } = found;
  return {
    title: [page?.name, app.name, `Ansehen als ${person.name}`]
      .filter(Boolean)
      .join(" – "),
  };
}

const Title = ({ children }: { children: string }) => (
  <h1 className="text-[1.375rem] leading-7 font-semibold wrap-anywhere">
    {children}
  </h1>
);

/** One page of the app, and for whoever manages its base what is missing in it. */
export async function AppScreen({ adresse, pageId }: Address) {
  const { app, address, page, account, readOrigin } = await requireAppPage(
    adresse,
    pageId,
  );
  const { published } = (await readOrigin()) ?? {};
  return (
    <>
      <AppManifestLink address={address} />
      {published && <GapList notes={gapNotes(published)} />}
      <Title>{page?.name ?? app.name}</Title>
      {page ? (
        <OpenedPage
          key={page.id}
          appId={app.id}
          page={page}
          fields={app.fields}
          timeZone={app.timeZone}
          account={account}
          canEdit={app.canEdit}
        />
      ) : (
        <EmptyState title="Noch keine Seiten">
          Diese App zeigt dir noch nichts.
        </EmptyState>
      )}
    </>
  );
}

/** One page of the app as a person gets it, who learns nothing of what is missing. */
export async function AppAsScreen({ id, appId, personId, pageId }: AddressAs) {
  const found = await requireAppPageAs(id, appId, personId, pageId);
  const { app, page, person, asEverybody } = found;
  return (
    <>
      <Title>{page?.name ?? app.name}</Title>
      {page ? (
        <OpenedPageAs
          // Nothing of what one of them gets may be shown for another one.
          key={`${person.id}:${page.id}`}
          workspaceId={id}
          appId={app.id}
          page={page}
          fields={app.fields}
          timeZone={app.timeZone}
          person={person}
        />
      ) : (
        <EmptyState title="Noch keine Seiten">
          {`Diese App zeigt ${asEverybody ? "ohne Konto" : person.name} noch nichts.`}
        </EmptyState>
      )}
    </>
  );
}
