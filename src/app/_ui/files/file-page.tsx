import Link from "next/link";
import { notFound } from "next/navigation";
import { fileUsagesAction } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/attachment-actions";
import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import { fileContentPath, fileFolderPath, filesPath } from "@/lib/auth/routes";
import {
  getFileDetails,
  getFileFolder,
  getTextPreview,
  listFileVersions,
  noteFileOpened,
} from "@/lib/files";
import { Actor } from "../actor";
import { buttonClass } from "../button";
import { Icon } from "../icons";
import { sectionClass, sectionHeading } from "../section";
import { InlineSign } from "../symbol";
import { ScanNote } from "../uploads/scan-note";
import { addedDay, adderOf } from "./adder";
import { FileMessages } from "./commands";
import { hasPreview } from "./content-type";
import { FileHead } from "./head";
import { NewVersion } from "./menus";
import { Preview } from "./preview";
import { fileSize } from "./size";
import { placeOf } from "./subject";
import { FileUsages } from "./usages";
import { VersionList } from "./version-list";
import { Frame, Page, placeAround, type Where } from "./views";

/** One file with its preview, its versions and where it is used. */
export async function FilePage({
  fileId,
  ...where
}: Where & { fileId: string }) {
  const { actor, workspaceId, place } = where;
  const file = await getFileDetails(actor, workspaceId, fileId);
  const around = await placeAround(where, file);
  if (!file || !around) notFound();
  const { places, home } = around;
  const { id, name, version, size, scanStatus, addedAt } = file;
  // Nothing is read for what shows its state or has a preview of its own.
  const isReadable =
    scanStatus !== "blocked" &&
    scanStatus !== "pending" &&
    !hasPreview(file.contentType!);
  const [folder, usages, versions, text] = await Promise.all([
    file.folderId === null ? null : getFileFolder(actor, file.folderId),
    fileUsagesAction(workspaceId, file.id, null),
    listFileVersions(actor, file.id),
    isReadable ? getTextPreview(actor, file.id) : null,
  ]);
  // Every other preview loads the content, which counts by itself.
  if (isReadable) noteFileOpened(file.id);
  const adder = adderOf(file);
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
            <div className="flex items-center gap-1.5">
              {scanStatus !== "blocked" && (
                <a
                  href={fileContentPath(id)}
                  download
                  data-tip="Herunterladen"
                  className={buttonClass("secondary", "compact")}
                >
                  <Icon name="download" />
                  <span className="max-md:sr-only">Herunterladen</span>
                </a>
              )}
              <Link
                href={fileFolderPath(workspaceId, place, file.folderId)}
                data-tip="Schließen"
                className={buttonClass("quiet", "compact")}
              >
                <Icon name="close" />
                <span className="sr-only">Schließen</span>
              </Link>
            </div>
          }
        />
        <div className="@container flex min-w-0 flex-col gap-4 p-4 md:px-6">
          <FileMessages />
          <div className="grid min-w-0 items-start gap-7 @min-[52rem]:grid-cols-[minmax(0,1fr)_21rem]">
            <Preview file={file} text={text} />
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
                      <InlineSign {...placeOf(file)} />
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
                  <h2 className={sectionHeading}>Versionen</h2>
                  {home.isOpen && <NewVersion subject={file} />}
                </div>
                <VersionList
                  file={id}
                  versions={versions}
                  canRestore={home.isOpen}
                />
              </section>
            </div>
          </div>
        </div>
      </Page>
    </Frame>
  );
}
