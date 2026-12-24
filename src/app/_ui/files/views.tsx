import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { fileUsagesAction } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/attachment-actions";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import type { Actor as ActingAccount } from "@/lib/auth/actor";
import { fileContentPath, fileFolderPath, filesPath } from "@/lib/auth/routes";
import {
  getFileDetails,
  getFileFolder,
  listFileEntries,
  listFilePlaces,
  type FileFolder,
  type FilePlaceInfo,
} from "@/lib/files";
import { maxFileBytes } from "@/lib/files/upload";
import { Actor } from "../actor";
import { AppPage } from "../app-page";
import { buttonClass } from "../button";
import { EmptyState } from "../empty-state";
import { Icon } from "../icons";
import { lastChangeDay } from "../last-change";
import { PlaceAction } from "../place-action";
import { sectionClass, sectionHeading } from "../section";
import { ScanNote } from "../uploads/scan-note";
import { addedDay, adderOf } from "./adder";
import {
  ENTRIES_PER_PART,
  listQuery,
  MAX_PARTS,
  readList,
  type ListAddress,
} from "./address";
import { FileCommands, FileMessages } from "./commands";
import { FileContent } from "./content";
import { hasPreview, iconOf } from "./content-type";
import { FileArea } from "./file-area";
import { FileHead } from "./head";
import { LiveFiles } from "./live-files";
import { AddMenu, NewVersion } from "./menus";
import { PlaceFilter } from "./place-filter";
import { fileSize } from "./size";
import { placeOf, type FilePlace, type Spot, type Subject } from "./subject";
import { FileTable } from "./table";
import { FileUsages } from "./usages";

// The files of a place, and with the same parts those of the whole workspace. The calling page has
// checked the place and that it belongs to the workspace of the address.

type Where = {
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
function Frame({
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
function Page({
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
          {canAdd && (
            <PlaceAction>
              <AddMenu />
            </PlaceAction>
          )}
          {content}
        </section>
      ) : (
        <AppPage
          title="Dateien"
          action={
            <div className="flex items-center gap-1.5">
              <PlaceFilter
                workspaceId={workspaceId}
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
async function placeAround(
  { actor, workspaceId, place }: Where,
  lies: Pick<FileFolder, "projectId" | "teamspaceId" | "personalId"> | null,
) {
  const places = await listFilePlaces(actor, workspaceId);
  const placeId = lies?.projectId ?? lies?.teamspaceId ?? lies?.personalId;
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

const PREVIEW =
  "bg-raise rounded-content flex min-h-64 min-w-0 flex-col items-center justify-center gap-3 p-4 text-center md:min-h-96 md:p-7";

export async function FilePage({
  fileId,
  ...where
}: Where & { fileId: string }) {
  const { actor, workspaceId, place } = where;
  const file = await getFileDetails(actor, workspaceId, fileId);
  const around = await placeAround(where, file);
  if (!file || !around) notFound();
  const { places, home } = around;
  const [folder, usages] = await Promise.all([
    file.folderId === null ? null : getFileFolder(actor, file.folderId),
    fileUsagesAction(workspaceId, file.id, null),
  ]);
  const { id, name, version, size, scanStatus, addedAt } = file;
  const contentType = file.contentType!;
  const adder = adderOf(file);
  const isBlocked = scanStatus === "blocked";
  return (
    <Frame
      {...where}
      places={places}
      home={{ place: placeOf(file), folderId: file.folderId }}
      current={file}
    >
      <Page place={place}>
        <FileHead
          subject={file}
          folders={folder ? [...folder.path, folder] : []}
          action={
            !isBlocked && (
              <a
                href={fileContentPath(id)}
                download
                title="Herunterladen"
                className={buttonClass("secondary", "compact")}
              >
                <Icon name="download" />
                <span className="max-md:sr-only">Herunterladen</span>
              </a>
            )
          }
        />
        <div className="@container flex min-w-0 flex-col gap-4 p-4 md:px-6">
          <FileMessages />
          <div className="grid min-w-0 items-start gap-7 @min-[52rem]:grid-cols-[minmax(0,1fr)_21rem]">
            <section aria-label="Vorschau" className={PREVIEW}>
              {isBlocked ? (
                <>
                  <h2 className="font-semibold">Diese Datei ist gesperrt</h2>
                  <p className="text-muted max-w-md">
                    Die Prüfung hat Schadsoftware gefunden. Niemand kann sie
                    öffnen oder herunterladen.
                  </p>
                </>
              ) : hasPreview(contentType) ? (
                <div className="w-full min-w-0">
                  <FileContent file={{ id, name, contentType, version }} />
                </div>
              ) : (
                <>
                  <Icon name={iconOf(file)} className="text-muted size-8" />
                  <p className="text-muted">
                    Für diese Art von Datei gibt es keine Vorschau.
                  </p>
                </>
              )}
            </section>
            <div className="flex min-w-0 flex-col gap-5">
              <section
                aria-label="Angaben"
                className={`${sectionClass} text-muted mt-0`}
              >
                {!place && (
                  <p className="wrap-anywhere">
                    Liegt in{" "}
                    <Link
                      href={filesPath(workspaceId, placeOf(file))}
                      className="text-fg underline"
                    >
                      {home.name}
                    </Link>
                    .
                  </p>
                )}
                <p>
                  {`${fileSize(size!)}, hinzugefügt am ${addedAt ? entryTime(addedAt) : addedDay(file)}`}
                </p>
                {adder && <Actor actor={adder} prefix="von " />}
                <ScanNote
                  status={scanStatus!}
                  version={version}
                  finding={file.finding}
                />
              </section>
              <section className={`${sectionClass} mt-0`}>
                <h2 className={sectionHeading}>Verwendet in</h2>
                <FileUsages
                  workspaceId={workspaceId}
                  file={id}
                  name={name}
                  first={usages}
                />
              </section>
              <section className={`${sectionClass} mt-0`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className={sectionHeading}>Version</h2>
                  {home.isOpen && <NewVersion subject={file} />}
                </div>
                <p className="text-muted">
                  {`Aktuell ist Version ${version} vom ${lastChangeDay({ on: file.versionOn, at: null, by: null })}.`}
                </p>
              </section>
            </div>
          </div>
        </div>
      </Page>
    </Frame>
  );
}
