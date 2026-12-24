import { memo, type ReactNode } from "react";
import { ColorDot } from "@/app/_ui/color";
import { Icon } from "@/app/_ui/icons";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import type { BaseEntryFiles } from "@/lib/bases/entry";
import type { CardSize } from "@/lib/bases/rules";
import type { Rows } from "./card-grid";
import { cellId } from "./cell-editor";
import { EntryMenu, listItem, type RowProps } from "./entry-rows";
import { entryName, fieldText } from "./entry-text";
import { isShown, Thumbnail } from "./file-value";
import { useSource } from "./source";
import { shownAs, type EntryField } from "./types";

/**
 * The entries of a gallery or a board. A row of cards is exactly `--row` high, whatever is in them, because the place of
 * all others is computed from that: the image, the name and one line for each of `--facts`.
 */
const GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,var(--card)),1fr))] gap-x-3 [--gap:0.75rem] [--row:calc(var(--image)+3.25rem+2px+var(--facts)*1.25rem)] *:not-data-card:col-span-full";
const SIZE: Record<CardSize, string> = {
  small: "[--card:8rem] [--image:5.5rem] md:[--card:9rem] md:[--image:6.5rem]",
  medium:
    "[--card:9.5rem] [--image:7.5rem] md:[--card:11.25rem] md:[--image:9.375rem]",
  large: "[--card:17.5rem] [--image:13rem] md:[--image:14rem]",
};
/** For the list of them. */
export const cardList = (size: CardSize) => `${GRID} ${SIZE[size]}`;

export const ITEM = "h-(--row) min-w-0 pb-(--gap)";
export const CARD =
  "border-line bg-bg rounded-box relative flex h-full flex-col overflow-hidden border";
const IMAGE = "h-(--image) w-full shrink-0";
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

const NoImage = () => (
  <span
    className={`${IMAGE} bg-raise text-faint flex items-center justify-center`}
  >
    <Icon name="image" className="size-6" />
  </span>
);

/** The first image that the account may see. Without one it says nothing about what else there is. */
function CardImage({ held }: { held: BaseEntryFiles | undefined }) {
  const file = held?.files.find(isShown);
  if (!file) return <NoImage />;
  // The name of the entry stands below it.
  return (
    <Thumbnail file={file} fallback={<NoImage />} alt="" className={IMAGE} />
  );
}

/** One value on a line of its own, which stays when there is none. */
function Fact({
  entry,
  field,
  people,
}: {
  entry: BaseEntry;
  field: EntryField;
  people: BasePerson[];
}) {
  const text = fieldText(entry, field, people);
  const as = shownAs(field);
  const value = entry.values[field.id];
  const color =
    as?.type === "single_select" &&
    as.options.find(({ id }) => id === value)?.color;
  const title = `${field.name}: ${text}`;
  return (
    <span className="text-muted flex h-5 min-w-0 items-center gap-1.5 text-[0.8125rem] leading-5">
      {text && (
        <>
          {color && <ColorDot color={color} />}
          <span title={title} className="min-w-0 truncate">
            {/* "Ja" alone tells nothing. */}
            <span className={as?.type === "checkbox" ? "" : "sr-only"}>
              {field.name}:{" "}
            </span>
            {text}
          </span>
        </>
      )}
    </span>
  );
}

/** What a card says: the image, unless there is none for all of them, the name and one line per field. */
export function CardContent({
  entry,
  image,
  columns,
  nameClass = "",
}: {
  entry: BaseEntry;
  /** Null for cards without room for one, undefined where the table has no field for it. */
  image: EntryField | null | undefined;
  columns: EntryField[];
  nameClass?: string;
}) {
  const { fields, people } = useSource();
  const name = entryName(entry, fields, people);
  return (
    <>
      {image !== null && <CardImage held={image && entry.files?.[image.id]} />}
      <span className="flex w-full min-w-0 flex-col px-3 py-2.5">
        <span
          title={name}
          className={`text-fg truncate leading-5 font-[550] ${nameClass}`}
        >
          {name}
        </span>
        {columns.map((field) => (
          <Fact key={field.id} {...{ entry, field, people }} />
        ))}
      </span>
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
