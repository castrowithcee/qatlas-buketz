import {
  Empty,
  EntryValue,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-value";
import {
  FileValue,
  isShown,
  Thumbnail,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/file-value";
import type { EntryField } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/types";
import type { BaseEntryFile } from "@/lib/bases/entry";
import { imageUrl } from "../files/content-type";
import { Icon } from "../icons";
import { useAppScene } from "./data";
import type { ShownEntry } from "./values";

type Shows = {
  /** Null for a value of the page, else the block of the view that has it. */
  blockId: string | null;
  shown: ShownEntry;
  field: EntryField;
};

/** The address that an image is shown from. */
export function useImageSource(blockId: string | null, entryId: string) {
  const { data } = useAppScene();
  return ({ id, version }: BaseEntryFile) =>
    imageUrl(id, version, data.fileUrl(blockId, entryId, id));
}

const filesOf = ({ entry }: ShownEntry, field: EntryField) =>
  entry.files?.[field.id]?.files ?? [];

/** The one image that is all there is in the field, to be shown as large as there is room. */
export function soleImage(shown: ShownEntry, field: EntryField) {
  const files = filesOf(shown, field);
  return files.length === 1 && isShown(files[0]!) ? files[0]! : null;
}

/** The files of a field to look at or to download, with their names. */
function Files({ blockId, shown, field }: Shows) {
  const { data } = useAppScene();
  const sourceOf = useImageSource(blockId, shown.entry.id);
  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {filesOf(shown, field).map((file) => (
        <li key={file.id} className="min-w-0">
          <a
            href={
              isShown(file)
                ? sourceOf(file)
                : data.fileUrl(blockId, shown.entry.id, file.id)
            }
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-target flex min-w-0 items-center gap-2 underline"
          >
            <Thumbnail
              file={file}
              source={sourceOf(file)}
              alt=""
              fallback={<Icon name="file" />}
            />
            <span className="min-w-0 wrap-anywhere">{file.name}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** A value as it reads in the base. `short`: in a line of a table. */
export function AppValue({
  short = false,
  ...shows
}: Shows & { short?: boolean }) {
  const { blockId, shown, field } = shows;
  const { entry, people } = shown;
  const sourceOf = useImageSource(blockId, entry.id);
  if (entry.values[field.id] === undefined) return <Empty />;
  if (field.type === "file") {
    return short ? (
      <FileValue held={entry.files![field.id]} short sourceOf={sourceOf} />
    ) : (
      <Files {...shows} />
    );
  }
  return (
    <span
      className={
        field.type === "long_text" && !short ? "whitespace-pre-line" : undefined
      }
    >
      <EntryValue field={field} entry={entry} people={people} short={short} />
    </span>
  );
}
