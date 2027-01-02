import { fieldText } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import { OptionSign } from "../option-sign";
import {
  shownAs,
  type EntryField,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/types";
import { WithoutAccountSign } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/without-account-sign";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import type { CardSize } from "@/lib/bases/rules";
import { Icon } from "../icons";

/** How the card of an entry looks, wherever its values come from. */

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
export const IMAGE = "h-(--image) w-full shrink-0";

export const NoImage = () => (
  <span
    className={`${IMAGE} bg-raise text-faint flex items-center justify-center`}
  >
    <Icon name="image" className="size-6" />
  </span>
);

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
  const option =
    as?.type === "single_select"
      ? as.options.find(({ id }) => id === value)
      : undefined;
  const title = `${field.name}: ${text}`;
  return (
    <span className="text-muted flex h-5 min-w-0 items-center gap-1.5 text-[0.8125rem] leading-5">
      {text && (
        <>
          {option && <OptionSign color={option.color} icon={option.icon} />}
          <span data-tip={title} className="min-w-0 truncate">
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

/** What a card says below its image: the name and one line per field. */
export function CardText({
  name,
  entry,
  people,
  columns,
  nameClass = "",
}: {
  name: string;
  entry: BaseEntry;
  people: BasePerson[];
  /** Beside the name. */
  columns: EntryField[];
  nameClass?: string;
}) {
  return (
    <span className="flex w-full min-w-0 flex-col px-3 py-2.5">
      <span
        data-tip={name}
        className={`text-fg flex items-center gap-1.5 leading-5 font-[550] ${nameClass}`}
      >
        <span className="min-w-0 truncate">{name}</span>
        <WithoutAccountSign entry={entry} />
      </span>
      {columns.map((field) => (
        <Fact key={field.id} {...{ entry, field, people }} />
      ))}
    </span>
  );
}
