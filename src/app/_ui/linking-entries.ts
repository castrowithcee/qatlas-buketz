import type { LinkingEntry, LinkingEntryPage } from "@/lib/bases";

/** An entry as a row of the list: it is there once for each field that links. */
export type EntryRow = Omit<LinkingEntry, "id"> & {
  id: string;
  entryId: string;
};

export const toEntryRows = ({ items, next }: LinkingEntryPage) => ({
  items: items.map((item): EntryRow => ({
    ...item,
    id: `${item.field.id}:${item.id}`,
    entryId: item.id,
  })),
  next: next && `${next.fieldId}:${next.entryId}`,
});

export const ENTRIES_PER_PAGE = 20;
