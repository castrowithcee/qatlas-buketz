import { useRef, type ReactNode } from "react";
import { fileContentPath } from "@/lib/auth/routes";
import {
  asThumbnail,
  iconOf,
  imageUrl,
  isImage,
  THUMBNAIL_MAX_BYTES,
} from "../files/content-type";
import { fileSize } from "../files/size";
import { Icon } from "../icons";
import { Menu } from "../menu";
import type { ChatFile } from "./api";

export type FileAction = "view" | "store";
type OnFile = (action: FileAction, file: ChatFile) => void;

/** Whether everybody who reads the message gets its content. */
export const isReleased = ({ scanStatus }: ChatFile) =>
  scanStatus === "clean" || scanStatus === "unscanned";
const isPicture = ({ contentType, size }: ChatFile) =>
  isImage(contentType) && size <= THUMBNAIL_MAX_BYTES;

const frame = "border-line bg-surface border";

/** A finger opens the file instead, which offers the same. */
function FileMenu({
  file,
  canStore,
  onFile,
  className = "",
}: {
  file: ChatFile;
  canStore: boolean;
  onFile: OnFile;
  className?: string;
}) {
  const download = useRef<HTMLAnchorElement>(null);
  return (
    <span
      className={`opacity-0 group-focus-within/file:opacity-100 group-hover/file:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:hidden ${className}`}
    >
      <Menu
        label={`Aktionen: „${file.name}“`}
        look="quiet"
        icon="actions"
        items={[
          { id: "download", label: "Herunterladen", icon: "download" },
          ...(canStore
            ? [
                {
                  id: "store",
                  label: "In Dateien ablegen",
                  icon: "files",
                } as const,
              ]
            : []),
        ]}
        onSelect={(id) => {
          if (id === "download") download.current!.click();
          else onFile("store", file);
        }}
      />
      <a ref={download} href={fileContentPath(file.id)} download hidden />
    </span>
  );
}

/** In place of a content that nobody gets, or not yet. */
const stateText = ({ scanStatus }: ChatFile) =>
  scanStatus === "blocked"
    ? { text: "Gesperrt", why: "Schadsoftware gefunden" }
    : { text: "Wird geprüft", why: null };

/** As high before it is loaded as after, so that nothing in the log moves. */
function Picture({
  file,
  isAlone,
  canStore,
  onFile,
}: {
  file: ChatFile;
  isAlone: boolean;
  canStore: boolean;
  onFile: OnFile;
}) {
  const { id, name, scanStatus } = file;
  const box = `${frame} rounded-box overflow-hidden ${isAlone ? "h-56 max-w-full min-w-32" : "h-28 w-full"}`;
  if (!isReleased(file)) {
    const { text, why } = stateText(file);
    return (
      <div
        className={`${box} text-muted flex flex-col items-center justify-center gap-1 p-2 text-center text-xs ${isAlone ? "w-64" : ""}`}
      >
        <Icon name={scanStatus === "blocked" ? "lock" : "clock"} />
        <span className={why ? "text-negative" : ""}>
          {text}
          {why && <span className="block">{why}</span>}
        </span>
        <span data-tip={name} className="max-w-full truncate">
          {name}
        </span>
      </div>
    );
  }
  return (
    <div
      className={`group/file relative flex max-w-full min-w-0 ${isAlone ? "" : "w-full"}`}
    >
      <button
        type="button"
        data-hold
        aria-label={`Bild öffnen: „${name}“`}
        data-tip={name}
        onClick={() => onFile("view", file)}
        className={`${box} hover:border-control`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={asThumbnail(imageUrl(id, 1))}
          alt={name}
          loading="lazy"
          decoding="async"
          draggable={false}
          className={`mx-auto h-full max-w-full [-webkit-touch-callout:none] ${isAlone ? "object-contain" : "w-full object-cover"}`}
        />
      </button>
      <FileMenu
        file={file}
        canStore={canStore}
        onFile={onFile}
        className={`${frame} rounded-control absolute right-1.5 bottom-1.5`}
      />
    </div>
  );
}

/** Any other file. */
function Card({
  file,
  canStore,
  onFile,
}: {
  file: ChatFile;
  canStore: boolean;
  onFile: OnFile;
}) {
  const { name, size, contentType, scanStatus } = file;
  const content = (detail: ReactNode) => (
    <>
      <span data-tip={name} className="block truncate">
        {name}
      </span>
      <span className="text-muted block truncate text-xs">{detail}</span>
    </>
  );
  const isBlocked = scanStatus === "blocked";
  const { text, why } = stateText(file);
  return (
    <div
      className={`${frame} group/file relative flex h-13 w-full max-w-[22rem] min-w-0 items-center gap-2.5 rounded-[0.5625rem] pr-1.5 pl-3 text-sm ${isReleased(file) ? "hover:border-control" : ""}`}
    >
      <Icon
        name={
          isBlocked
            ? "lock"
            : scanStatus === "pending"
              ? "clock"
              : iconOf({ kind: "file", contentType })
        }
        className="text-muted size-5 shrink-0"
      />
      {isReleased(file) ? (
        <>
          <button
            type="button"
            data-hold
            onClick={() => onFile("view", file)}
            // The whole card opens it.
            className="min-w-0 flex-1 text-left after:absolute after:inset-0"
          >
            <span className="sr-only">Datei öffnen: </span>
            {content(
              fileSize(size) +
                (scanStatus === "unscanned" ? " · Ungeprüft" : ""),
            )}
          </button>
          <FileMenu
            file={file}
            canStore={canStore}
            onFile={onFile}
            className="relative"
          />
        </>
      ) : (
        <div className="min-w-0 flex-1">
          {content(
            <span className={isBlocked ? "text-negative" : ""}>
              {why ? `${text}: ${why}` : `${text} · ${fileSize(size)}`}
            </span>,
          )}
        </div>
      )}
    </div>
  );
}

/** What is attached to a message: pictures to see, and a card for everything else. */
export function MessageFiles({
  files,
  canStore,
  onFile,
}: {
  files: ChatFile[];
  /** Whether they can be copied into a place. */
  canStore: boolean;
  onFile: OnFile;
}) {
  if (files.length === 0) return null;
  const pictures = files.filter(isPicture);
  const others = files.filter((file) => !isPicture(file));
  const isAlone = pictures.length === 1;
  return (
    <div className="w-full py-0.5">
      <ul
        aria-label="Dateien"
        className={`grid max-w-[34rem] gap-1.5 ${isAlone ? "grid-cols-[minmax(0,1fr)]" : "grid-cols-[repeat(auto-fill,minmax(6rem,1fr))]"}`}
      >
        {pictures.map((file) => (
          <li key={file.id} className="flex min-w-0">
            <Picture
              file={file}
              isAlone={isAlone}
              canStore={canStore}
              onFile={onFile}
            />
          </li>
        ))}
        {others.map((file) => (
          <li key={file.id} className="col-span-full flex min-w-0">
            <Card file={file} canStore={canStore} onFile={onFile} />
          </li>
        ))}
      </ul>
    </div>
  );
}
