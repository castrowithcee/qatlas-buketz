import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { discardCopies, type FileCopy } from "@/lib/files";
import { listBlockFiles } from "@/lib/links/derive";
import { ConversionError } from "./collab";
import type { PreparedChange } from "./content-write";
import { UUID } from "./read";

/**
 * The files of pages that change their place: those that nothing else uses go along, all others stay
 * (app.move_page_files). What the pages show is known from app.page_file_usage only some seconds
 * after a change. Newer content is converted here, which can take seconds and belongs in front of
 * the transaction. Under the locks it is only checked whether that still holds.
 *
 * Boards take their files along by the same rules, so a page here may as well be a board. What the
 * two do each in their own way is in FileHolders.
 */

/** What a page showed at a revision, where page_content does not hold it yet or the page will change. */
export type ReadPage = {
  page: string;
  revision: number;
  /** Those with a file. */
  blocks: string[];
  files: string[];
};

export type PageFiles = {
  /** Those that go with the pages. */
  moving: string[];
  /** The folder that each of them has left, if it lay in one. */
  folders: Record<string, string>;
  /** Those that stay because something else uses them, as far as the actor sees them. */
  left: { id: string; name: string }[];
  /** How many more stay. */
  leftHidden: number;
  /** New files that the pages show now instead of those left. */
  copied: string[];
};
export const NO_FILES: PageFiles = {
  moving: [],
  folders: {},
  left: [],
  leftHidden: 0,
  copied: [],
};

export type PageChange<Change = PreparedChange> = {
  page: string;
  change: Change;
};
/** What is known and done in front of the transaction that moves pages, see copy-files.ts. */
export type PreparedFiles<Change = PreparedChange> = {
  read: ReadPage[];
  copies: FileCopy[];
  /** Lets the pages show the copies. */
  changes: PageChange<Change>[];
};

/** Reading and changing the content of pages, or that of boards. */
export type FileHolders<Change> = {
  /** Null when the actor does not see it. */
  read: (within: Within, page: string) => Promise<ReadPage | null>;
  /**
   * The change that lets the page show the second file of each pair instead of the first, null when
   * it shows none. Null instead of both when the actor does not see the page.
   */
  relink: (
    within: Within,
    page: string,
    files: [string, string][],
  ) => Promise<{ read: ReadPage; change: Change | null } | "refused" | null>;
  /** Within the transaction that moves it. False when the content is not what was prepared. */
  store: (
    client: PoolClient,
    actor: Actor,
    page: string,
    change: Change,
  ) => Promise<boolean>;
};

/** Why nothing is copied, and then nothing moves either. */
export type CopyRefusal = {
  status:
    /** More than COPY_MAX_FILES, COPY_MAX_BYTES or COPY_MAX_PAGES. */
    | "too_much_to_copy"
    /** The storage failed. */
    | "copy_failed"
    /** One of the pages is too large or of a newer format. */
    | "pages_unchangeable"
    /** One of the pages is protected against changes. */
    | "pages_locked";
};

/** How a caller wants the files to be treated. */
export type FileOptions<Change = PreparedChange> = {
  /** Copies those that stay for the new place, as far as they have a released version. */
  copyLeft?: boolean;
  /**
   * Only these go along, each of them only if it would anyway, and into its folder if that is still
   * there: those that a move took, to take it back. Not with copyLeft.
   */
  only?: { id: string; folderId: string | null }[];
  /** For a caller that already has a transaction open when it moves, made with the same copyLeft. */
  prepared?: PreparedFiles<Change> | CopyRefusal;
};

/** A page has got newer content that concerns its files. Nothing was written. */
export const UNREAD = { status: "unread" } as const;

/** The same, or what stays has changed, when something was written already: ends the transaction. */
export class Outdated extends Error {
  constructor() {
    super("The files of the pages have changed since they were prepared");
    this.name = "Outdated";
  }
}

/** One transaction in which the pages are visible. */
export type Within = <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;

async function selectUnread(
  client: PoolClient,
  pages: string[],
  read: ReadPage[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM app.pages_to_read($1, $2) AS id",
    [pages, JSON.stringify(read)],
  );
  return rows.map(({ id }) => id);
}

/** Reads those of the pages whose files are not known yet. Pages the actor may not edit are left out. */
export async function readPages(
  holders: Pick<FileHolders<never>, "read">,
  within: Within,
  selectPages: (client: PoolClient) => Promise<string[]>,
): Promise<ReadPage[]> {
  const unread = await within(async (client) =>
    selectUnread(client, await selectPages(client), []),
  );
  const read: ReadPage[] = [];
  for (const page of unread) {
    const shown = await holders.read(within, page);
    if (shown) read.push(shown);
  }
  return read;
}

export function shownAt(
  page: string,
  revision: number,
  json: string,
): ReadPage {
  const { content = [] } = JSON.parse(json) as { content?: unknown[] };
  const found = listBlockFiles(content);
  return {
    page,
    revision,
    blocks: [...new Set(found.map(({ block }) => block))],
    files: [...new Set(found.map(({ id }) => id))],
  };
}

const ATTEMPTS = 5;

/**
 * Runs what needs the files of pages, once with what the caller has prepared, else again as long as
 * somebody changes them in between. Throws a ConversionError when that does not end. Copies that
 * became no file go again, only those of the caller are left to the cleanup.
 */
export async function withPages<
  T extends { status: string },
  Change = PreparedChange,
>(
  actor: Actor,
  given: PreparedFiles<Change> | CopyRefusal | undefined,
  prepare: (
    known: PreparedFiles<Change>,
  ) => Promise<PreparedFiles<Change> | CopyRefusal>,
  run: (prepared: PreparedFiles<Change>) => Promise<T | typeof UNREAD>,
): Promise<T | CopyRefusal> {
  const copies = new Map<string, FileCopy>();
  try {
    for (let left = given ? 1 : ATTEMPTS; left > 0; left--) {
      const prepared =
        given ??
        (await prepare({
          read: [],
          copies: [...copies.values()],
          changes: [],
        }));
      if ("status" in prepared) return prepared;
      if (!given) for (const it of prepared.copies) copies.set(it.id, it);
      try {
        const result = await run(prepared);
        if (result !== UNREAD) return result as T;
      } catch (error) {
        if (!(error instanceof Outdated)) throw error;
      }
    }
  } finally {
    await discardCopies(actor, [...copies.values()]);
  }
  throw new ConversionError("conversion_busy");
}

type FileRow = {
  id: string;
  name: string | null;
  moves: boolean;
  folder?: string | null;
};

function toFiles(rows: FileRow[]): PageFiles {
  const left = rows.filter(({ moves }) => !moves);
  const seen = left.flatMap(({ id, name }) =>
    name === null ? [] : [{ id, name }],
  );
  return {
    moving: rows.filter(({ moves }) => moves).map(({ id }) => id),
    folders: Object.fromEntries(
      rows.flatMap(({ id, folder }) => (folder ? [[id, folder]] : [])),
    ),
    left: seen,
    leftHidden: left.length - seen.length,
    copied: [],
  };
}

/** What would become of the files if the pages left their place. Null when they are unread. */
export async function selectPageFiles(
  client: PoolClient,
  pages: string[],
  placeId: string,
  read: ReadPage[],
): Promise<PageFiles | null> {
  if ((await selectUnread(client, pages, read)).length > 0) return null;
  const { rows } = await client.query<FileRow>(
    "SELECT id, name, moves FROM app.page_files($1, $2, $3) ORDER BY lower(name), id",
    [pages, placeId, JSON.stringify(read)],
  );
  return toFiles(rows);
}

/**
 * Moves the files that go with the pages, which are locked and still in their old place. Null when
 * they are unread, then nothing was written. Whoever names folders holds the lock of their tree.
 */
export async function movePageFiles(
  client: PoolClient,
  pages: string[],
  from: string,
  to: string,
  read: ReadPage[],
  only?: FileOptions["only"],
): Promise<PageFiles | null> {
  if ((await selectUnread(client, pages, read)).length > 0) return null;
  const { rows } = await client.query<FileRow>(
    `SELECT id, name, moves, folder FROM app.move_page_files($1, $2, $3, $4, $5)
      ORDER BY lower(name), id`,
    [
      pages,
      from,
      to,
      JSON.stringify(read),
      only?.map(({ id }) => id).filter((id) => UUID.test(id)) ?? null,
    ],
  );
  const files = toFiles(rows);
  const returning = (only ?? []).filter(
    ({ id, folderId }) =>
      folderId !== null && UUID.test(folderId) && files.moving.includes(id),
  );
  if (returning.length > 0) {
    await client.query("SELECT app.return_files($1, $2)", [
      returning.map(({ id }) => id),
      returning.map(({ folderId }) => folderId),
    ]);
  }
  return files;
}
