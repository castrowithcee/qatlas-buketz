import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import type { Actor as ActingAccount } from "@/lib/auth/actor";
import { cleanupPath, fileFolderPath, filesPath } from "@/lib/auth/routes";
import {
  getFileFolder,
  listFileEntries,
  listFilePlaces,
  type FileFolder,
  type FilePlaceInfo,
} from "@/lib/files";
import { maxFileBytes } from "@/lib/files/upload";
import { hasPlacePermission, hasWorkspacePermission } from "@/lib/permissions";
import { AppPage } from "../app-page";
import { EmptyState } from "../empty-state";
import { PlaceAction } from "../place-action";
import {
  ENTRIES_PER_PART,
  listQuery,
  MAX_PARTS,
  readList,
  type ListAddress,
} from "./address";
import { CleanupEntry } from "./cleanup-entry";
import { FileCommands, FileMessages } from "./commands";
import { FileArea } from "./file-area";
import { FileHead } from "./head";
import { LiveFiles } from "./live-files";
import { AddMenu } from "./menus";
import { PlaceFilter } from "./place-filter";
import { placeOf, type FilePlace, type Spot, type Subject } from "./subject";
import { FileTable } from "./table";

// The files of a place, and with the same parts those of the whole workspace. The calling page has
// checked the place and that it belongs to the workspace of the address.

export type Where = {
  actor: ActingAccount;
  workspaceId: string;
  /** Null for the files of all places. */
  place: FilePlace | null;
};

const open = (places: FilePlaceInfo[]): FilePlace[] =>
  places
    .filter(({ isOpen }) => isOpen)
    .map(({ id, kind, name }) => ({ id, kind, name }));

/** Around every view. In a place its layout keeps the page up to date. */
export function Frame({
  actor,
  workspaceId,
  place,
  places,
  home,
  current,
  children,
}: Where & {
  places: FilePlaceInfo[];
  home: Spot | null;
  current: Subject | null;
  children: ReactNode;
}) {
  const { accountId } = actor;
  const content = (
    <FileCommands
      // Another view starts anew.
      key={current?.id ?? "top"}
      accountId={accountId}
      workspaceId={workspaceId}
      shown={place}
      home={home}
      current={current}
      places={open(places)}
      maxBytes={maxFileBytes()}
    >
      {children}
    </FileCommands>
  );
  return place ? (
    content
  ) : (
    <LiveFiles accountId={accountId} workspaceId={workspaceId}>
      {content}
    </LiveFiles>
  );
}

/** A page with a head of its own: in a place its layout has the rest around it. */
export function Page({
  place,
  children,
}: Pick<Where, "place"> & { children: ReactNode }) {
  return place ? (
    <div data-flush className="flex min-w-0 flex-col">
      {children}
    </div>
  ) : (
    <main className="flex w-full min-w-0 flex-col">{children}</main>
  );
}

/** The entries of one level, or what there is to do without any. */
async function Entries({
  actor,
  workspaceId,
  place,
  folder,
  address,
  canAdd,
}: Where & {
  folder: FileFolder | null;
  address: ListAddress;
  canAdd: boolean;
}) {
  const { placeIds, parts, after } = address;
  const isFiltered = placeIds.length > 0;
  const page = await listFileEntries(actor, workspaceId, {
    placeIds: place ? [place.id] : isFiltered ? placeIds : null,
    folderId: folder?.id ?? null,
    limit: parts * ENTRIES_PER_PART,
    after,
  });
  if (!page) notFound();
  const path = fileFolderPath(workspaceId, place, folder?.id ?? null);
  const start = path + listQuery({ placeIds, parts: 1, after: null });
  const isEmpty = page.items.length === 0;
  return (
    <FileArea entries={page.items} canAdd={canAdd}>
      {isEmpty && (after || isFiltered) ? (
        <p className="text-muted flex flex-wrap items-center gap-x-2 text-sm">
          {after
            ? "Ab hier gibt es nichts mehr."
            : "An den gewählten Orten liegt hier nichts."}
          <Link
            href={after ? start : path}
            className="min-h-target inline-flex items-center underline"
          >
            {after ? "Zum Anfang der Liste" : "Filter entfernen"}
          </Link>
        </p>
      ) : isEmpty ? (
        <EmptyState
          title={folder ? "Dieser Ordner ist leer" : "Noch keine Dateien"}
          action={canAdd && <AddMenu only="upload" />}
        >
          {canAdd
            ? "Zieh Dateien vom Rechner hierher, lade sie hoch oder lege Ordner an."
            : "Hier liegt nichts, das du sehen kannst."}
        </EmptyState>
      ) : (
        <FileTable
          entries={page.items}
          more={
            page.next && parts < MAX_PARTS
              ? path + listQuery({ ...address, parts: parts + 1 })
              : null
          }
          next={
            page.next &&
            path + listQuery({ placeIds, parts: 1, after: page.next })
          }
          start={after && start}
        />
      )}
    </FileArea>
  );
}

/** The top of a place or of all places. */
export async function FilesPage({
  actor,
  workspaceId,
  place,
  query,
}: Where & { query: URLSearchParams }) {
  const places = await listFilePlaces(actor, workspaceId);
  const read = readList(query);
  const address = {
    ...read,
    placeIds: place
      ? []
      : read.placeIds.filter((id) => places.some((one) => one.id === id)),
  };
  const editable = open(places);
  const canAdd = place
    ? editable.some(({ id }) => id === place.id)
    : editable.length > 0;
  const canClean = place
    ? await hasPlacePermission(place.kind, actor, place.id, "project.manage")
    : await hasWorkspacePermission(actor, workspaceId, "places.manage");
  const cleanup = canClean && (
    <CleanupEntry href={cleanupPath(workspaceId, place)} />
  );
  const content = (
    <>
      <FileMessages />
      <Entries
        {...{ actor, workspaceId, place, address, canAdd }}
        folder={null}
      />
    </>
  );
  return (
    <Frame
      {...{ actor, workspaceId, place, places }}
      home={place && { place, folderId: null }}
      current={null}
    >
      {place ? (
        <section data-wide className="flex min-w-0 flex-col gap-2">
          <h2 className="sr-only">Dateien</h2>
          {(canAdd || canClean) && (
            <PlaceAction>
              <div className="flex items-center gap-1.5">
                {cleanup}
                {canAdd && <AddMenu />}
              </div>
            </PlaceAction>
          )}
          {content}
        </section>
      ) : (
        <AppPage
          title="Dateien"
          action={
            <div className="flex items-center gap-1.5">
              {cleanup}
              <PlaceFilter
                path={filesPath(workspaceId, null)}
                places={places}
                chosen={address.placeIds}
              />
              <AddMenu />
            </div>
          }
        >
          <section data-wide className="flex min-w-0 flex-col gap-2">
            <h2 className="sr-only">Alle Dateien</h2>
            {content}
          </section>
        </AppPage>
      )}
    </Frame>
  );
}

/** The place in which something lies, null where the address does not show it. */
export async function placeAround(
  { actor, workspaceId, place }: Where,
  lies: Pick<
    FileFolder,
    "projectId" | "teamspaceId" | "personalId" | "baseId"
  > | null,
) {
  const places = await listFilePlaces(actor, workspaceId);
  const placeId =
    lies?.projectId ?? lies?.teamspaceId ?? lies?.personalId ?? lies?.baseId;
  const home = places.find(({ id }) => id === placeId);
  return home && (!place || place.id === home.id) ? { places, home } : null;
}

export async function FolderPage({
  folderId,
  query,
  ...where
}: Where & { folderId: string; query: URLSearchParams }) {
  const { actor, workspaceId, place } = where;
  const folder = await getFileFolder(actor, folderId);
  const around = await placeAround(where, folder);
  if (!folder || !around) notFound();
  const { places, home } = around;
  const { parentId, path, ...rest } = folder;
  const subject: Subject = {
    ...rest,
    kind: "folder",
    placeName: home.name,
    folderId: parentId,
    scanStatus: null,
  };
  return (
    <Frame
      {...where}
      places={places}
      home={{
        place: placeOf(subject),
        folderId: folder.id,
        folderName: folder.name,
      }}
      current={subject}
    >
      <Page place={place}>
        <FileHead
          subject={subject}
          folders={path}
          action={home.isOpen && <AddMenu />}
        />
        <section
          aria-label="Inhalt des Ordners"
          className="flex min-w-0 flex-col gap-2 p-4 pt-2 md:px-6"
        >
          {!place && (
            <p className="text-muted text-sm wrap-anywhere">
              {`Liegt in „${home.name}“.`}
            </p>
          )}
          <FileMessages />
          <Entries
            {...{ actor, workspaceId, place, folder }}
            address={{ ...readList(query), placeIds: [] }}
            canAdd={home.isOpen}
          />
        </section>
      </Page>
    </Frame>
  );
}
