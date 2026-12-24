import { createContext, useContext } from "react";
import { projectKey } from "@/app/_ui/use-save";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import type { EntryField, TablePlace } from "./types";

/** What every part of a table of entries works with. */
export type EntrySource = {
  place: TablePlace;
  canEdit: boolean;
  /** In their order, the first one names the entry. */
  fields: EntryField[];
  people: BasePerson[];
  /** An entry as far as it is loaded. */
  find: (entryId: string) => BaseEntry | undefined;
  /** Takes over an entry that this account has just changed. */
  put: (entry: BaseEntry) => void;
  /** Keeps this entry up to date wherever it stands, until called with null. */
  follow: (entry: BaseEntry | null) => void;
  /** Loads anew what is shown, after a change that did not answer with the entry. */
  reload: () => void;
  /** Of an upload. */
  maxBytes: number;
  /** Asks to delete them. Missing for who may not. */
  remove?: (entries: BaseEntry[]) => void;
};

export const SourceContext = createContext<EntrySource | null>(null);

export function useSource(): EntrySource {
  const source = useContext(SourceContext);
  if (!source) throw new Error("outside of a table");
  return source;
}

/** Stands for the id of an entry that is not created yet. */
export const NEW = "new";

/** Where useSave keeps the inputs of a table. It begins with the base, so that losing it finds them. */
export const inputsKey = ({ accountId, baseId, tableId }: TablePlace) =>
  `${projectKey(accountId, baseId)}table:${tableId}:entry:`;

/** The key of one value below inputsKey. */
export const inputName = (entryId: string, fieldId: string) =>
  `${entryId}:field.${fieldId}`;

export function readInputName(name: string) {
  const [entryId = "", fieldId = ""] = name.split(":field.");
  return { entryId, fieldId };
}
