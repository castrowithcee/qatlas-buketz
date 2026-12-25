import {
  MAX_WINDOWS,
  type EntryWindow,
  type GroupValue,
  type Stand,
} from "./request";

/**
 * The lines of a table or list from top to bottom without holding them: all have the same height, so
 * the place of each follows from its number alone.
 */

/** Entries are loaded this many at a time. */
export const PAGE = 50;

export type Section = {
  /** Stable while the entries change. Empty for all entries without groups. */
  key: string;
  count: number;
  /** Of a group. */
  group?: { value: GroupValue; name?: string | null };
};
export type Line =
  | { kind: "group"; section: Section }
  /** `offset`: its place in the section. */
  | { kind: "entry"; section: Section; offset: number };
/** Where an entry stands. */
export type EntryPlace = { section: Section; offset: number };
/** Entries of a section that are loaded together. */
export type Page = { key: string; section: Section; number: number };

export const sectionKey = (value: GroupValue) => JSON.stringify(value);

export const sectionsOf = ({ count, groups }: Stand): Section[] =>
  groups
    ? groups.map(({ value, name, count }) => ({
        key: sectionKey(value),
        count,
        group: { value, name },
      }))
    : [{ key: "", count }];

export type Lines = {
  sections: Section[];
  /** Where each of them begins, with its heading, and how many of its entries are shown. */
  parts: { section: Section; start: number; size: number }[];
  count: number;
  at: (line: number) => Line | undefined;
  /** The line of an entry of a section, or with -1 of its heading. */
  lineOf: (key: string, offset: number) => number | undefined;
};

export function linesOf(
  sections: Section[],
  isClosed: (key: string) => boolean = () => false,
): Lines {
  const parts: Lines["parts"] = [];
  let count = 0;
  for (const section of sections) {
    const size = isClosed(section.key) ? 0 : section.count;
    parts.push({ section, start: count, size });
    count += (section.group ? 1 : 0) + size;
  }
  const heading = (section: Section) => (section.group ? 1 : 0);
  return {
    sections,
    parts,
    count,
    at(line) {
      if (line < 0 || line >= count) return undefined;
      // Several start at the same line when some have none; the last of them holds it.
      let low = 0;
      let high = sections.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (parts[middle]!.start <= line) low = middle;
        else high = middle - 1;
      }
      const { section, start } = parts[low]!;
      const offset = line - start - heading(section);
      return offset < 0
        ? { kind: "group", section }
        : { kind: "entry", section, offset };
    },
    lineOf(key, offset) {
      const at = sections.findIndex((section) => section.key === key);
      const section = sections[at];
      if (!section || offset >= section.count) return undefined;
      // Within a closed group only its heading is there.
      return (
        parts[at]!.start +
        (isClosed(key) && offset >= 0 ? 0 : offset + heading(section))
      );
    },
  };
}

export const pageOf = (section: Section, offset: number): Page => {
  const number = Math.floor(offset / PAGE);
  return { key: `${number}:${section.key}`, section, number };
};

/** What has to be loaded for these lines, from the first up to but without the last one. */
export function pagesOf(lines: Lines, from: number, to: number): Page[] {
  const pages = new Map<string, Page>();
  for (let line = from; line < to; line++) {
    const found = lines.at(line);
    if (found?.kind !== "entry") continue;
    const page = pageOf(found.section, found.offset);
    pages.set(page.key, page);
  }
  return [...pages.values()];
}

/** The entries on the lines from the first to the last, which can be above it, at most so many. */
export function placesOn(
  lines: Lines,
  first: number,
  last: number,
  most: number,
): EntryPlace[] {
  const places: EntryPlace[] = [];
  const step = last < first ? -1 : 1;
  for (let line = first; places.length < most; line += step) {
    const found = lines.at(line);
    if (found?.kind === "entry") places.push(found);
    if (line === last) break;
  }
  return places;
}

/** How many lines the server renders. */
export const FIRST_LINES = 50;
/** How many columns of a board a wide window has in sight. */
const FIRST_LANES = 4;
/** What the page comes with: the first lines, or with `byLane` how the first groups begin. */
export const firstPages = (stand: Stand, byLane = false) =>
  byLane
    ? sectionsOf(stand)
        .slice(0, FIRST_LANES)
        .map((section) => pageOf(section, 0))
    : pagesOf(linesOf(sectionsOf(stand)), 0, FIRST_LINES).slice(0, MAX_WINDOWS);

export const windowOf = ({ section, number }: Page): EntryWindow => ({
  offset: number * PAGE,
  // Never less, because others may have added some.
  limit: PAGE,
  ...(section.group && { value: section.group.value }),
});
