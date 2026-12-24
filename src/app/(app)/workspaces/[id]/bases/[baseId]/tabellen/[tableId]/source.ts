import { createContext, useContext } from "react";
import { projectKey } from "@/app/_ui/use-save";
import type { TableData } from "./data";
import type { TablePlace } from "./types";

/** What every part of a table of entries works with. */
export type EntrySource = Omit<TableData, "hasMore"> & {
  place: TablePlace;
  canEdit: boolean;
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
