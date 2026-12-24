"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { Actor, type ActorRef } from "@/app/_ui/actor";
import { Button, buttonClass } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { FileContent } from "@/app/_ui/files/content";
import { hasPreview, imageUrl, isImage } from "@/app/_ui/files/content-type";
import { fileSize } from "@/app/_ui/files/size";
import { FileUsages } from "@/app/_ui/files/usages";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { sectionClass, sectionHeading } from "@/app/_ui/section";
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
import { fileContentPath, filePath } from "@/lib/auth/routes";
import { isMarkdownName, MARKDOWN_FILE_MAX_BYTES } from "@/lib/files/rules";
import type { Finding, ScanStatus } from "@/lib/files/shown";
import {
  attachFileAction,
  detachAttachmentAction,
  projectFilesAction,
  type AttachmentAnswer,
  type ProjectFiles,
} from "../attachment-actions";
import type { CommentTarget } from "../comment-actions";
import { PageFromFile } from "./page-from-file";
import { Hidden, NO_ANSWER, useSend } from "./use-send";

export type AttachmentItem = {
  id: string;
  file: string;
  name: string;
  contentType: string;
  size: number;
  attachedBy: ActorRef;
  /** YYYY-MM-DD */
  attachedOn: string;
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

const unanswered = (): AttachmentAnswer => ({
  status: "refused",
  message: NO_ANSWER,
});

export function AttachmentList({
  accountId,
  target,
  items,
  canAttach,
  maxBytes,
}: {
  accountId: string;
  target: CommentTarget;
  items: AttachmentItem[];
  canAttach: boolean;
  maxBytes: number;
}) {
  const router = useRouter();
  const scope = `${accountId}:${target.projectId}:${target.taskId}`;
  const url = `/api/v1/tasks/${target.taskId}/projects/${target.projectId}/attachments`;
  const uploads = useUploads(scope);
  const section = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [previewed, setPreviewed] = useState<string | null>(null);
  // By id, so that a preview closes once a refresh reports the file as blocked.
  const shown = items.find(
    ({ id, scanStatus }) => id === previewed && scanStatus !== "blocked",
  );

  const upload = useCallback(
    (files: Iterable<File>) => {
      for (const file of files) {
        startUpload(
          scope,
          url,
          file,
          () => router.refresh(),
          maxBytes,
          "Die Aufgabe gibt es hier nicht mehr.",
        );
      }
    },
    [scope, url, router, maxBytes],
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

  const drop = canAttach && {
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

  return (
    <section
      ref={section}
      aria-label="Anhänge"
      {...drop}
      className={`rounded-box ${sectionClass} ${over ? "outline-accent bg-active outline-2 outline-offset-4 outline-dashed" : ""}`}
    >
      <h3 className={sectionHeading}>Anhänge</h3>
      {items.length === 0 && open.length === 0 && (
        <p className="text-muted text-sm">Noch keine Anhänge.</p>
      )}
      {items.length > 0 && (
        <ul aria-label="Angehängte Dateien" className="flex flex-col">
          {items.map((item) => (
            <Attachment
              key={item.id}
              target={target}
              item={item}
              onPreview={() => setPreviewed(item.id)}
            />
          ))}
        </ul>
      )}
      <UploadList
        scope={scope}
        uploads={open}
        settled={() => router.refresh()}
      />
      {canAttach && (
        <>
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
            <Existing target={target} attached={items} />
          </div>
          <p className="text-muted text-sm">
            Dateien lassen sich auch hierher ziehen oder einfügen.
          </p>
        </>
      )}
      {shown && (
        <Sheet
          wide
          title={shown.name}
          footer={null}
          onClose={() => setPreviewed(null)}
        >
          <FileContent
            file={{ ...shown, id: shown.file, version: shown.fileVersion }}
          />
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
  );
}

function Attachment({
  target,
  item,
  onPreview,
}: {
  target: CommentTarget;
  item: AttachmentItem;
  onPreview: () => void;
}) {
  const detach = useSend<AttachmentAnswer>(detachAttachmentAction, unanswered);
  const blocked = item.scanStatus === "blocked";
  const image = isImage(item.contentType);
  const preview = hasPreview(item.contentType);
  const tile = "rounded-control bg-active size-10 shrink-0";
  return (
    <li className="flex flex-col gap-1 py-1.5">
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        {image && !blocked && item.size <= THUMBNAIL_MAX_BYTES ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl(item.file, item.fileVersion)}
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
            href={filePath(
              target.workspaceId,
              { kind: "project", id: target.projectId },
              item.file,
            )}
            className="min-h-target inline-flex items-center self-start font-medium break-all underline"
          >
            {item.name}
          </Link>
          <span className="text-muted text-xs">
            {`${fileSize(item.size)}, angehängt am ${day.format(new Date(item.attachedOn))}`}
          </span>
          <Actor actor={item.attachedBy} prefix="von " />
          <ScanNote
            status={item.scanStatus}
            version={item.fileVersion}
            finding={item.finding}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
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
        {blocked ? (
          <Button
            look="quiet"
            icon="download"
            aria-label={`Herunterladen: „${item.name}“`}
            disabled
          >
            Herunterladen
          </Button>
        ) : (
          <a
            href={fileContentPath(item.file)}
            download
            aria-label={`Herunterladen: „${item.name}“`}
            className={buttonClass("quiet")}
          >
            <Icon name="download" />
            Herunterladen
          </a>
        )}
        {item.detachable && (
          <form {...detach.form} data-control={`detach-${item.id}`}>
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
        {/* detachable tells that the account may edit in the place of the file. */}
        {item.detachable &&
          !blocked &&
          item.size <= MARKDOWN_FILE_MAX_BYTES &&
          isMarkdownName(item) && (
            <PageFromFile file={item.file} name={item.name} />
          )}
      </div>
      {detach.answer?.status === "refused" && (
        <Notice tone="error">{detach.answer.message}</Notice>
      )}
      <UsagesOnDemand
        workspaceId={target.workspaceId}
        file={item.file}
        name={item.name}
      />
    </li>
  );
}

/** Which tasks and pages use the file. They load when asked for. */
function UsagesOnDemand({
  workspaceId,
  file,
  name,
}: {
  workspaceId: string;
  file: string;
  name: string;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button
        look="quiet"
        className="self-start"
        aria-label={`Verwendet in: „${name}“`}
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        Verwendet in
      </Button>
      {isOpen && (
        <FileUsages workspaceId={workspaceId} file={file} name={name} />
      )}
    </>
  );
}

/** Attaches a file that lies in the opened project already. The files load when asked for. */
function Existing({
  target,
  attached,
}: {
  target: CommentTarget;
  attached: AttachmentItem[];
}) {
  const attach = useSend<AttachmentAnswer>(attachFileAction, unanswered);
  const [files, setFiles] = useState<ProjectFiles | null>(null);
  const [state, setState] = useState<"closed" | "loading" | "open" | "failed">(
    "closed",
  );

  async function load(before: ProjectFiles | null) {
    setState("loading");
    const page = await projectFilesAction(target, before?.next ?? null).catch(
      () => null,
    );
    if (!page) return setState("failed");
    setFiles({
      items: [...(before?.items ?? []), ...page.items],
      next: page.next,
    });
    setState("open");
  }

  const options = files?.items.filter(
    ({ id }) => !attached.some(({ file }) => file === id),
  );
  return (
    <>
      <Button
        look="quiet"
        aria-expanded={state !== "closed"}
        disabled={state === "loading"}
        onClick={() => {
          attach.reset();
          if (state === "closed") void load(null);
          else setState("closed");
        }}
      >
        Vorhandene Datei anhängen
      </Button>
      {state !== "closed" && (
        <div className="flex w-full flex-col gap-2 text-sm">
          {state === "loading" && <Notice>Dateien werden geladen.</Notice>}
          {state === "failed" && (
            <Notice tone="error">
              Die Dateien konnten nicht geladen werden.
            </Notice>
          )}
          {options && options.length === 0 && !files!.next && (
            <p className="text-muted">
              In diesem Projekt gibt es keine weitere Datei.
            </p>
          )}
          {options && options.length > 0 && (
            <form
              {...attach.form}
              data-control="attach-existing"
              className="flex flex-wrap items-end gap-2"
            >
              <Hidden fields={target} />
              <div className="min-w-0 flex-1 basis-40">
                <Select
                  label="Datei des Projekts"
                  name="fileId"
                  required
                  empty="Datei wählen"
                  options={options}
                />
              </div>
              <Button type="submit" disabled={attach.busy}>
                Anhängen
              </Button>
            </form>
          )}
          {files?.next && state === "open" && (
            <Button
              look="quiet"
              className="self-start"
              onClick={() => void load(files)}
            >
              Weitere Dateien laden
            </Button>
          )}
          {attach.answer?.status === "refused" && (
            <Notice tone="error">{attach.answer.message}</Notice>
          )}
        </div>
      )}
    </>
  );
}
