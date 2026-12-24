import { useState, type ReactNode } from "react";
import { imageUrl, isImage } from "@/app/_ui/files/content-type";
import { Icon } from "@/app/_ui/icons";
import type { BaseEntryFile, BaseEntryFiles } from "@/lib/bases/entry";
import { Chips, Empty } from "./entry-value";

// shortcut: the original serves as thumbnail; make smaller ones once tables get slow.
const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;

const isShown = ({ contentType, scanStatus, size }: BaseEntryFile) =>
  isImage(contentType) &&
  (scanStatus === "clean" || scanStatus === "unscanned") &&
  size <= THUMBNAIL_MAX_BYTES;

/** A small picture of an image, else or when it does not load what stands for it. */
export function Thumbnail({
  file,
  fallback,
}: {
  file: BaseEntryFile;
  fallback: ReactNode;
}) {
  const source = imageUrl(file.id, file.version);
  const [failed, setFailed] = useState<string | null>(null);
  if (!isShown(file) || failed === source) return fallback;
  return (
    // next/image would fetch it again on the server, without the session.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={source}
      alt={file.name}
      width={32}
      height={32}
      loading="lazy"
      onError={() => setFailed(source)}
      className="rounded-control bg-active size-8 shrink-0 object-cover"
    />
  );
}

const named = (file: BaseEntryFile) => (
  <span className="flex min-w-0 items-center gap-1">
    <Icon name="file" />
    <span className="truncate">{file.name}</span>
  </span>
);

/** The files of a field as they read. `short`: the first one and how many there are besides. */
export function FileValue({
  held,
  short,
}: {
  held: BaseEntryFiles | undefined;
  short: boolean;
}) {
  const { files = [], hidden = 0, unavailable = 0 } = held ?? {};
  if (files.length + hidden + unavailable === 0) return <Empty />;
  const shown = short ? files.slice(0, 1) : files;
  const more = files.length - shown.length;
  return (
    <span
      className={`flex min-w-0 items-center gap-1 ${short ? "" : "flex-wrap"}`}
    >
      {shown.map((file) => (
        <Thumbnail key={file.id} file={file} fallback={named(file)} />
      ))}
      {more > 0 && (
        <span className="shrink-0 text-xs">
          <span aria-hidden="true">+{more}</span>
          <span className="sr-only">und {more} weitere</span>
        </span>
      )}
      {hidden + unavailable > 0 && (
        <Chips
          names={[]}
          hidden={hidden}
          unavailable={unavailable}
          short={short}
        />
      )}
    </span>
  );
}
