import type { ReactNode } from "react";
import { controlClass } from "./control-class";

/** One entry of a list to choose from. */
export type Option = {
  id: string;
  /** What the search and a screen reader go by. */
  name: string;
  /** Decorative, before the name, such as a `ColorDot`, an `Avatar` or a `StatusSign`. */
  sign?: ReactNode;
  /** In place of the name, how the value looks once it is chosen, such as a `Status` or a `Chip`. It says the name. */
  look?: ReactNode;
  /** What tells it apart from others, behind the name. The search finds it as well. */
  detail?: string;
  /** Heading over the entries that follow each other with the same one. */
  group?: string;
  disabled?: boolean;
};

/** Of a list whose entries are found elsewhere: they are always those of the last answer, see `usePeopleSearch`. */
export type Lookup = {
  /** Has to be told everything that is typed. */
  search: (text: string) => void;
  /** What is shown is not yet the answer to what was typed last. */
  isPending: boolean;
  /** In place of entries that are missing, or below them. */
  message: { isError: boolean; text: string } | null;
  /** Fetches the next entries. Undefined when there are no others. */
  more?: () => void;
};

/** From this many entries on, a list can be searched. */
export const SEARCH_FROM = 9;

export const SEARCH_CLASS = `${controlClass} mb-1 shrink-0`;

/** Case and accents make no difference. */
const loose = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const beginsWith = (name: string, text: string) =>
  loose(name).startsWith(loose(text));

export function findOptions<T extends Option>(
  options: readonly T[],
  query: string,
): readonly T[] {
  const wanted = loose(query.trim());
  if (!wanted) return options;
  return options.filter(({ name, detail = "" }) =>
    loose(`${name} ${detail}`).includes(wanted),
  );
}

/** The next entry whose name begins so, from the chosen one on and then from the top. A single letter leaves that one. */
export function nextOption<T extends Option>(
  options: readonly T[],
  start: string,
  chosen: string,
): T | undefined {
  const at = Math.max(
    0,
    options.findIndex(({ id }) => id === chosen) + (start.length > 1 ? 0 : 1),
  );
  return [...options.slice(at), ...options.slice(0, at)].find(
    ({ name, disabled }) => !disabled && beginsWith(name, start),
  );
}

/** An entry in the list, and as the chosen one. */
export function OptionLook({
  option: { name, sign, look, detail },
  isLine = false,
}: {
  option: Option;
  /** What does not fit into one line is cut off. */
  isLine?: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {sign}
      <span className={isLine ? "min-w-0 truncate" : "min-w-0 wrap-anywhere"}>
        {look ?? name}
      </span>
      {detail && (
        <span
          className={`text-muted ml-auto text-xs ${isLine ? "min-w-0 truncate" : "min-w-0 text-right wrap-anywhere"}`}
        >
          {detail}
        </span>
      )}
    </span>
  );
}
