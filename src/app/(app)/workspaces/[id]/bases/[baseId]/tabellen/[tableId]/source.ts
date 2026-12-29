import { createContext, useContext } from "react";
import { projectKey } from "@/app/_ui/use-save";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import type { EntryField, TablePlace } from "./types";

/** What every part of a table of entries works with. */
export type EntrySource = {
  place: TablePlace;
  canEdit: boolean;
  /** Whether this account may write comments. */
  canComment: boolean;
  /** In their order, the first one names the entry. */
  fields: EntryField[];
  /** Whom the entries name, as far as they are loaded, and whom new ones start with. All others are searched. */
  people: BasePerson[];
  /** An entry as far as it is loaded. */
  find: (entryId: string) => BaseEntry | undefined;
  /** Takes over an entry that this account has just changed. `isQuiet`: no list shows what has changed of it. */
  put: (entry: BaseEntry, isQuiet?: boolean) => void;
  /** Keeps this entry up to date wherever it stands, until called with null. */
  follow: (entry: BaseEntry | null) => void;
  /** Loads anew what is shown, after a change that did not answer with the entry. */
  reload: () => void;
  /** Of an upload. */
  maxBytes: number;
  /** Opens an entry, whatever is known of it. */
  open: (entryId: string) => void;
  /** Adds a copy behind the entry and opens it, or says why not. Missing for who may not. */
  duplicate?: (entry: BaseEntry) => Promise<string | null>;
  /** Asks to delete them. Missing for who may not. */
  remove?: (entries: BaseEntry[]) => void;
};

export const SourceContext = createContext<EntrySource | null>(null);

export function useSource(): EntrySource {
  const source = useContext(SourceContext);
  if (!source) throw new Error("outside of a table");
  return source;
}

/** The description of an entry as it is entered, with the revision that it was made from. */
export type EntryText = { text: string; revision: number };

/** Stands for the id of an entry that is not created yet. */
export const NEW = "new";

/** Where useSave keeps the inputs of a table. It begins with the base, so that losing it finds them. */
export const inputsKey = ({ accountId, baseId, tableId }: TablePlace) =>
  `${projectKey(accountId, baseId)}table:${tableId}:entry:`;

/** The key of one value below inputsKey. */
export const inputName = (entryId: string, fieldId: string) =>
  `${entryId}:field.${fieldId}`;

/** The same for the description of an entry. */
export const descriptionName = (entryId: string) => `${entryId}:description`;

/** Whether it is a comment on an entry, whose key ends as that of a comment on a task. */
export const isCommentName = (name: string) => /^[^:]+:comment/.test(name);

/** `fieldId`: null for the description. */
export function readInputName(name: string) {
  const [entryId = "", fieldId = null] = name.split(":field.");
  return { entryId: entryId.replace(/:description$/, ""), fieldId };
}
