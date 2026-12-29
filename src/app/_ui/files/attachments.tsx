"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  Hidden,
  NO_ANSWER,
  useSend,
} from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { Actor, type ActorRef } from "@/app/_ui/actor";
import {
  CloseAdd,
  PartHeading,
  shownClass,
  useAddPanel,
} from "@/app/_ui/add-part";
import { Button, buttonClass } from "@/app/_ui/button";
import { FileContent } from "@/app/_ui/files/content";
import {
  asThumbnail,
  hasPreview,
  imageUrl,
  isImage,
} from "@/app/_ui/files/content-type";
import { HtmlPreview } from "@/app/_ui/files/html-preview";
import { ObjectDrop } from "@/app/_ui/files/object-drop";
import { fileSize } from "@/app/_ui/files/size";
import { FileUsages } from "@/app/_ui/files/usages";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { onRowHover } from "@/app/_ui/row-actions";
import { sectionClass } from "@/app/_ui/section";
import { Sheet } from "@/app/_ui/sheet";
import { ScanNote } from "@/app/_ui/uploads/scan-note";
import { UploadList } from "@/app/_ui/uploads/upload-list";
import {
  hasFiles,
  removeUpload,
  startUpload,
  useUploads,
  type Upload,
} from "@/app/_ui/uploads/uploads";
import { fileContentPath } from "@/lib/auth/routes";
import { isHtmlName } from "@/lib/files/rules";
import type { Finding, ScanStatus } from "@/lib/files/shown";

export type AttachmentAnswer =
  { status: "done" } | { status: "refused"; message: string };

export type AttachmentItem = {
  id: string;
  file: string;
  name: string;
  contentType: string;
  size: number;
  /** This and the day, as YYYY-MM-DD, are missing where nobody keeps them. */
  attachedBy?: ActorRef;
  attachedOn?: string;
  detachable: boolean;
  fileVersion: number;
  scanStatus: ScanStatus;
  /** Only for whoever uploaded it. */
  finding: Finding | null;
};

// shortcut: the original serves as thumbnail; make smaller ones once lists get slow.
const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;

const day = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** Nobody gets an HTML file as a page before the virus scan has released it. */
const isShown = (item: AttachmentItem) =>
  hasPreview(item.contentType) ||
  (isHtmlName(item) && item.scanStatus !== "pending");

export const unanswered = (): AttachmentAnswer => ({
  status: "refused",
  message: NO_ANSWER,
});

/** The menu of the row of a file, with further entries of the caller. */
export type RowMenu = (
  more: MenuItem[],
  onSelect: (id: string) => void,
) => ReactNode;

/** The files attached to an object: to see them, and for who may, to add and to detach them. */
export function Attachments({
  workspaceId,
  scope,
  url,
  gone,
  target,
  detach,
  items,
  hrefOf,
  note,
  canAttach,
  maxBytes,
  onChanged,
  chooser,
  actionsOf,
  dropOn,
}: {
  workspaceId: string;
  /** Of the uploads. */
  scope: string;
  /** Takes a file by POST and attaches it. */
  url: string;
  /** Says that the object is not there any more. */
  gone: string;
  /** Names the object in the form that detaches a file. */
  target: Record<string, string>;
  detach: (
    previous: AttachmentAnswer | null,
    form: FormData,
  ) => Promise<AttachmentAnswer>;
  items: AttachmentItem[];
  /** Where a file opens. */
  hrefOf: (fileId: string) => string;
  /** Tells of what else is attached. */
  note?: ReactNode;
  canAttach: boolean;
  maxBytes: number;
  /** After an upload. */
  onChanged: () => void;
  /** Attaches a file that is there already. */
  chooser: ReactNode;
  /** What else can be done with a file: the menu of its row with more entries, or nothing. */
  actionsOf?: (item: AttachmentItem, menu: RowMenu) => ReactNode;
  /** The name of the object, when files can be dropped anywhere on it and not only here. */
  dropOn?: string;
}) {
  const uploads = useUploads(scope);
  const section = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [previewed, setPreviewed] = useState<string | null>(null);
  // By id, so that a preview closes once a refresh reports the file as blocked.
  const shown = items.find(
    (item) =>
      item.id === previewed && item.scanStatus !== "blocked" && isShown(item),
  );

  // An upload can end long after this was rendered.
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  const upload = useCallback(
    (files: Iterable<File>) => {
      for (const file of files) {
        startUpload(scope, url, file, () => changed.current(), maxBytes, gone);
      }
    },
    [scope, url, gone, maxBytes],
  );

  // A finished upload stands until the refreshed page lists its attachment.
  const listed = (entry: Upload) =>
    entry.status === "done" && items.some(({ id }) => id === entry.stored?.id);
  useEffect(() => {
    uploads.filter(listed).forEach(({ key }) => removeUpload(scope, key));
  });

  useEffect(() => {
    if (!canAttach) return;
    function onPaste(event: ClipboardEvent) {
      const data = event.clipboardData;
      if (!data || data.files.length === 0) return;
      const at = event.target as HTMLElement;
      // Another dialog on top, such as a new task, keeps what is pasted into it.
      const around = section.current!.closest("dialog, article");
      if (at !== document.body && !around?.contains(at)) return;
      // Text copied from an office program comes with a picture of it: in an input, text wins.
      if (
        at.closest("input, textarea, [contenteditable]") &&
        data.types.includes("text/plain")
      ) {
        return;
      }
      event.preventDefault();
      upload(data.files);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [canAttach, upload]);

  const drop = canAttach &&
    dropOn === undefined && {
      onDragOver(event: DragEvent) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeave(event: DragEvent) {
        if (!section.current!.contains(event.relatedTarget as Node)) {
          setOver(false);
        }
      },
      onDrop(event: DragEvent) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setOver(false);
        upload(event.dataTransfer.files);
      },
    };

  const open = uploads.filter((entry) => !listed(entry));
  const {
    isOpen: isPanelOpen,
    open: openPanel,
    close: closePanel,
    panelRef: panelRef,
    onKeyDown: onPanelKeyDown,
  } = useAddPanel("file", canAttach);
  const isFilled = items.length > 0 || open.length > 0 || Boolean(note);

  return (
    <>
      {/* Outside the section, which hides while it is empty. */}
      {dropOn !== undefined && (
        <ObjectDrop name={dropOn} onFiles={canAttach ? upload : undefined} />
      )}
      <section
        ref={section}
        aria-label="Anhänge"
        {...drop}
        className={`rounded-box group/part ${sectionClass.replace("flex", "")} ${shownClass(isFilled || isPanelOpen)} ${over ? "outline-accent bg-active outline-2 outline-offset-4 outline-dashed" : ""}`}
      >
        <PartHeading
          title="Anhänge"
          onAdd={canAttach && isFilled ? openPanel : undefined}
        />
        {items.length > 0 && (
          <ul aria-label="Angehängte Dateien" className="flex flex-col">
            {items.map((item) => (
              <Attachment
                key={item.id}
                workspaceId={workspaceId}
                target={target}
                detach={detach}
                item={item}
                href={hrefOf(item.file)}
                onPreview={() => setPreviewed(item.id)}
                actionsOf={actionsOf}
              />
            ))}
          </ul>
        )}
        {note}
        <UploadList scope={scope} uploads={open} settled={onChanged} />
        {canAttach && (
          <div
            ref={panelRef}
            onKeyDown={onPanelKeyDown}
            className={`${shownClass(isPanelOpen)} flex-col gap-1.5`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                look="quiet"
                icon="upload"
                className="-ml-3"
                onClick={() => input.current!.click()}
              >
                Datei hochladen
              </Button>
              <input
                ref={input}
                type="file"
                multiple
                hidden
                aria-label="Dateien zum Hochladen"
                onChange={(event) => {
                  upload(event.target.files ?? []);
                  // The same file can be chosen again.
                  event.target.value = "";
                }}
              />
              {chooser}
            </div>
            <p className="text-muted text-sm">
              Dateien lassen sich auch hierher ziehen oder einfügen.
            </p>
            <CloseAdd onClose={closePanel} />
          </div>
        )}
        {shown && (
          <Sheet
            wide
            title={shown.name}
            footer={null}
            onClose={() => setPreviewed(null)}
          >
            {isHtmlName(shown) ? (
              <HtmlPreview
                key={shown.fileVersion}
                id={shown.file}
                name={shown.name}
              />
            ) : (
              <FileContent
                file={{ ...shown, id: shown.file, version: shown.fileVersion }}
              />
            )}
            <a
              href={fileContentPath(shown.file)}
              download
              className={`${buttonClass()} self-start`}
            >
              <Icon name="download" />
              Herunterladen
            </a>
          </Sheet>
        )}
      </section>
    </>
  );
}

function Attachment({
  workspaceId,
  target,
  detach: send,
  item,
  href,
  onPreview,
  actionsOf,
}: Pick<
  Parameters<typeof Attachments>[0],
  "workspaceId" | "target" | "detach" | "actionsOf"
> & {
  item: AttachmentItem;
  href: string;
  onPreview: () => void;
}) {
  const detach = useSend<AttachmentAnswer>(send, unanswered);
  const [showsUsages, setShowsUsages] = useState(false);
  const download = useRef<HTMLAnchorElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const blocked = item.scanStatus === "blocked";
  const image = isImage(item.contentType);
  const preview = isShown(item);
  const tile = "rounded-control bg-active size-10 shrink-0";
  const menu: RowMenu = (more, onSelect) => (
    <Menu
      label={`Aktionen: „${item.name}“`}
      look="quiet"
      icon="actions"
      // Only the trigger fades: what an entry of the caller says stays in sight.
      className={`noscript:hidden ${onRowHover} md:pointer-fine:aria-expanded:opacity-100`}
      items={[
        {
          id: "download",
          label: "Herunterladen",
          icon: "download",
          disabled: blocked,
        },
        {
          id: "usages",
          label: "Verwendet in",
          checked: showsUsages,
          toggle: true,
        },
        ...more,
        ...(item.detachable
          ? [
              {
                id: "detach",
                label: "Lösen",
                icon: "close" as const,
                separated: true,
                disabled: detach.busy,
              },
            ]
          : []),
      ]}
      onSelect={(id) => {
        if (id === "download") download.current?.click();
        else if (id === "usages") setShowsUsages(!showsUsages);
        else if (id === "detach") form.current!.requestSubmit();
        else onSelect(id);
      }}
    />
  );
  return (
    <li className="group/row flex flex-col gap-1 py-1.5">
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        {image && !blocked && item.size <= THUMBNAIL_MAX_BYTES ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={asThumbnail(imageUrl(item.file, item.fileVersion))}
            alt=""
            loading="lazy"
            className={`${tile} object-cover`}
          />
        ) : (
          <span className={`${tile} flex items-center justify-center`}>
            <Icon name="file" className="size-5" />
          </span>
        )}
        <div className="flex min-w-0 flex-1 basis-40 flex-col">
          <Link
            href={href}
            className="min-h-target inline-flex items-center self-start font-medium break-all underline"
          >
            {item.name}
          </Link>
          <span className="text-muted text-xs">
            {fileSize(item.size)}
            {item.attachedOn &&
              `, angehängt am ${day.format(new Date(item.attachedOn))}`}
          </span>
          {item.attachedBy && <Actor actor={item.attachedBy} prefix="von " />}
          <ScanNote
            status={item.scanStatus}
            version={item.fileVersion}
            finding={item.finding}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {preview && (
            <Button
              look="quiet"
              aria-label={`Vorschau: „${item.name}“`}
              disabled={blocked}
              onClick={onPreview}
            >
              Vorschau
            </Button>
          )}
          <span
            className={`max-md:hidden max-md:noscript:inline ${onRowHover}`}
          >
            {blocked ? (
              <Button
                look="quiet"
                icon="download"
                label={`Herunterladen: „${item.name}“`}
                disabled
              />
            ) : (
              <a
                ref={download}
                href={fileContentPath(item.file)}
                download
                aria-label={`Herunterladen: „${item.name}“`}
                data-tip="Herunterladen"
                className={buttonClass("quiet", "square")}
              >
                <Icon name="download" />
              </a>
            )}
          </span>
          {actionsOf?.(item, menu) || menu([], () => {})}
        </div>
      </div>
      {item.detachable && (
        <form
          {...detach.form}
          ref={form}
          data-control={`detach-${item.id}`}
          className="hidden noscript:block"
        >
          <Hidden fields={{ ...target, attachmentId: item.id }} />
          <Button
            type="submit"
            look="quiet"
            disabled={detach.busy}
            aria-label={`Lösen: „${item.name}“`}
          >
            Lösen
          </Button>
        </form>
      )}
      {detach.answer?.status === "refused" && (
        <Notice tone="error">{detach.answer.message}</Notice>
      )}
      {showsUsages && (
        <FileUsages
          workspaceId={workspaceId}
          file={item.file}
          name={item.name}
        />
      )}
    </li>
  );
}
