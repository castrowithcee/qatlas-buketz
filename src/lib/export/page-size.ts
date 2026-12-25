/** How many entries the next page of an export takes, so that long texts do not add up in memory. */

export const FIRST_ENTRY_PAGE = 100;
const MIN_ENTRIES = 10;
const MAX_ENTRIES = 500;
const PAGE_CHARS = 4_000_000;

/** chars: of the last page as JSON, count: its entries, more than 0. */
export const nextEntryPage = (chars: number, count: number) =>
  Math.min(
    MAX_ENTRIES,
    Math.max(MIN_ENTRIES, Math.floor((PAGE_CHARS * count) / chars)),
  );
