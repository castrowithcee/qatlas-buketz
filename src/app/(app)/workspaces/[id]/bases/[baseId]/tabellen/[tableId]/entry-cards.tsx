import { memo, type ReactNode } from "react";
import { CARD, CardText, IMAGE, ITEM, NoImage } from "@/app/_ui/bases/card";
import type { BaseEntry } from "@/lib/bases";
import type { BaseEntryFiles } from "@/lib/bases/entry";
import type { Rows } from "./card-grid";
import { cellId } from "./cell-editor";
import { EntryMenu, listItem, type RowProps } from "./entry-rows";
import { entryName } from "./entry-text";
import { isShown, Thumbnail } from "./file-value";
import { useSource } from "./source";
import type { EntryField } from "./types";

export { CARD, cardList, ITEM } from "@/app/_ui/bases/card";

const ON_HOVER =
  "pointer-fine:opacity-0 pointer-fine:group-hover/card:opacity-100 pointer-fine:focus-within:opacity-100";

/** Room for cards and headings that are not there. */
export function CardGap({ headings, cards }: Rows) {
  if (headings + cards === 0) return null;
  return (
    <li
      role="none"
      style={{
        height: `calc(${headings} * var(--line) + ${cards} * var(--row))`,
      }}
    />
  );
}

/** The first image that the account may see. Without one it says nothing about what else there is. */
function CardImage({ held }: { held: BaseEntryFiles | undefined }) {
  const file = held?.files.find(isShown);
  if (!file) return <NoImage />;
  // The name of the entry stands below it.
  return (
    <Thumbnail file={file} fallback={<NoImage />} alt="" className={IMAGE} />
  );
}

/** What a card says: the image, unless there is none for all of them, the name and one line per field. */
export function CardContent({
  entry,
  image,
  columns,
  nameClass,
}: {
  entry: BaseEntry;
  /** Null for cards without room for one, undefined where the table has no field for it. */
  image: EntryField | null | undefined;
  columns: EntryField[];
  nameClass?: string;
}) {
  const { fields, people } = useSource();
  return (
    <>
      {image !== null && <CardImage held={image && entry.files?.[image.id]} />}
      <CardText
        name={entryName(entry, fields, people)}
        {...{ entry, people, columns, nameClass }}
      />
    </>
  );
}

export const EntryCard = memo(function EntryCard({
  entry,
  image,
  columns,
  within,
  onOpen,
  canChoose,
  mark,
  isChoosing,
  isChosen,
  isActive,
  onMark,
  ...place
}: RowProps & {
  /** The field with the image, undefined without any. */
  image?: EntryField;
  /** The keys are at this card: Tab goes to what else is on it. */
  isActive: boolean;
}) {
  const { fields, people } = useSource();
  const name = entryName(entry, fields, people);
  const { line } = place;
  const open = () => onOpen(entry, within);
  return (
    <li {...listItem(place)} data-card className={ITEM}>
      <div
        className={`group/card ${CARD} ${isChosen ? "border-accent" : "hover:border-control"}`}
      >
        <button
          type="button"
          aria-haspopup="dialog"
          data-cell={cellId(entry.id, fields[0]!.id, within)}
          onClick={open}
          className="flex min-h-0 w-full flex-1 flex-col text-left focus-visible:-outline-offset-2"
        >
          <CardContent entry={entry} image={image} columns={columns} />
        </button>
        {isChosen && (
          <span
            aria-hidden="true"
            className="bg-accent/10 pointer-events-none absolute inset-0"
          />
        )}
        {mark && (
          <label
            className={`bg-surface rounded-control absolute start-1 top-1 flex size-[32px] items-center justify-center max-md:size-[44px] pointer-coarse:size-[44px] ${isChoosing ? "" : `max-md:hidden pointer-coarse:hidden ${ON_HOVER}`}`}
          >
            <input
              type="checkbox"
              tabIndex={isActive ? 0 : -1}
              aria-label={`„${name}“ auswählen`}
              checked={isChosen}
              onChange={({ nativeEvent }) =>
                onMark(line, (nativeEvent as MouseEvent).shiftKey === true)
              }
              className="accent-accent size-4 min-h-0 min-w-0"
            />
          </label>
        )}
        <div
          className={`bg-surface rounded-control absolute end-1 top-1 flex ${ON_HOVER}`}
        >
          <EntryMenu
            {...{ entry, canChoose, line, isChosen, onMark }}
            onOpen={open}
          />
        </div>
      </div>
    </li>
  );
});

/** Where a card comes. The keys can already go there. */
export function WaitingCard({
  id,
  hasImage = true,
  dragId,
  ...place
}: Parameters<typeof listItem>[0] & {
  /** As in `data-cell`. */
  id: string;
  hasImage?: boolean;
  /** Others can be dropped behind it. */
  dragId?: string;
}): ReactNode {
  return (
    <li {...listItem(place)} data-card data-drag-item={dragId} className={ITEM}>
      <div
        data-cell={id}
        tabIndex={-1}
        className={`${CARD} focus-visible:-outline-offset-2`}
      >
        {hasImage && <span className={`${IMAGE} bg-raise`} />}
        <span aria-hidden="true" className="bg-active m-3 h-2 w-3/5 rounded" />
        <span className="sr-only">Eintrag wird geladen</span>
      </div>
    </li>
  );
}
