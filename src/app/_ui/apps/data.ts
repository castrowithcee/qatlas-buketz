import { createContext, useContext } from "react";
import type {
  AppChart,
  AppEntry,
  AppPerson,
  AppViewSummary,
  OpenAppField,
} from "@/lib/apps";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import type { BaseSort } from "@/lib/bases/entry-query";
import type { ButtonRun } from "@/lib/automations/buttons";
import type {
  Choices,
  FormGuard,
  FormProof,
  OwnEntries,
  SendAnswer,
} from "../entry-form/answers";
import type { PressAnswer } from "../rule-button";
import type { KnownEntries } from "./known";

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

/** New values by field id, based on the state that the entry was told with. */
export type EntryChange = { state: string; values: Record<string, unknown> };
export type ChangeAnswer =
  /** As the entry is now, null when it is not shown there any more. */
  | { status: "changed"; entry: AppEntry | null }
  /** Others changed one of the fields. Nothing was written. */
  | { status: "conflict"; entry: AppEntry }
  /** A value does not fit its field. */
  | { status: "invalid" }
  /** The account does not change this here any more, whatever the reason. */
  | { status: "refused" };

export type AppEdit = {
  /** Before the names of inputs that are not saved yet. It begins with the account. */
  inputsKey: string;
  /** Whoever changes something, who can be chosen in every field for a person. */
  account: AppPerson;
  /**
   * Changes an entry of the block, or of the page. It fails when there is no answer: the same change once more then
   * takes effect at most once.
   */
  change: (
    blockId: string | null,
    entryId: string,
    change: EntryChange,
  ) => Promise<ChangeAnswer>;
  /**
   * Adds an entry with a form. Without it the account only reads. It fails when there is no answer: the same key with
   * the same values then adds at most one entry.
   */
  send?: (
    blockId: string,
    values: Record<string, unknown>,
    key: string,
    proof?: FormProof,
  ) => Promise<SendAnswer>;
  /** What a link in a form can be set to. Null when the form is not there for the account. */
  choices?: (
    blockId: string,
    fieldId: string,
    q: string,
    signal?: AbortSignal,
  ) => Promise<Choices | null>;
  /** Without an entry for a button that has its own, on a page of kind free. */
  press?: (blockId: string, entryId: string | null) => Promise<PressAnswer>;
  /** Null once the page does not show the entry or the button any more. */
  run?: (
    blockId: string,
    entryId: string | null,
    runId: string,
  ) => Promise<Pick<ButtonRun, "status" | "reason"> | null>;
};

/** Forms for everybody. Whoever has no account can do nothing else. */
export type AppForms = Pick<AppEdit, "inputsKey" | "send" | "choices"> & {
  /** Of the form in a block, always the same one. */
  guard: (blockId: string) => FormGuard;
  /** What was sent with it, for whoever has the link to that. Always the same as well. */
  own: (blockId: string) => OwnEntries;
};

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
  /** Without it everything is only read, also what the app marks as editable. */
  edit?: AppEdit;
  /** In place of edit without an account. */
  forms?: AppForms;
  /** What is told at the fields that the app marks as editable while there is no edit. */
  editableNote?: string;
  /** Why nothing can be sent or pressed here, while edit cannot. */
  lockedNote?: string;
};

export type AppFields = Record<string, OpenAppField>;

export type AppScene = {
  data: AppData;
  fields: AppFields;
  /** That of the base, where days begin. */
  timeZone: string;
  /** Another number lets everything in sight load anew, and the rest once it comes there. */
  round: number;
  known: KnownEntries;
};

/** What the address of a page has brought to change what was sent with a form. Another object each time. */
export const ArrivedLink = createContext<{
  blockId: string;
  secret: string;
} | null>(null);

const Scene = createContext<AppScene | null>(null);
export const AppSceneProvider = Scene.Provider;
export const useAppScene = () => useContext(Scene)!;
