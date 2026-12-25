import { createContext, useContext } from "react";
import type {
  AppChart,
  AppEntry,
  AppViewSummary,
  OpenAppField,
} from "@/lib/apps";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import type { BaseSort } from "@/lib/bases/entry-query";

/**
 * What the blocks of an app need besides their own description. They know neither an address nor a session nor whether
 * they stand in the app, in its editor or on a page: whoever shows them says where their entries come from.
 */

/** A part of the entries. Without a sort they are in the order of the view. */
export type AskedEntries = {
  limit: number;
  /** The next of the part before it. */
  cursor?: string;
  filter?: BaseFilter;
  sort?: BaseSort[];
  q?: string;
};
export type FoundEntries = { items: AppEntry[]; next: string | null };

/**
 * The entries of one page. Null stands for everything that shows none, whatever the reason, and a promise that fails for
 * an answer that did not come. A block is named by its id, null for the page itself, which is one of kind list.
 */
export type AppData = {
  entries: (
    blockId: string | null,
    asked: AskedEntries,
    signal: AbortSignal,
  ) => Promise<FoundEntries | null>;
  /** One of the page with the values of all of its blocks. */
  entry: (entryId: string, signal: AbortSignal) => Promise<AppEntry | null>;
  summary: (
    blockId: string,
    signal: AbortSignal,
  ) => Promise<AppViewSummary | null>;
  chart: (blockId: string, signal: AbortSignal) => Promise<AppChart | null>;
  /** The address of a file that an entry has in a block, or in one of the page. */
  fileUrl: (blockId: string | null, entryId: string, fileId: string) => string;
};

export type AppFields = Record<string, OpenAppField>;

export type AppScene = {
  data: AppData;
  fields: AppFields;
  /** Another number lets everything in sight load anew, and the rest once it comes there. */
  round: number;
};

const Scene = createContext<AppScene | null>(null);
export const AppSceneProvider = Scene.Provider;
export const useAppScene = () => useContext(Scene)!;
