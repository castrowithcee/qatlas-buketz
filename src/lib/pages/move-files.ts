import type { PoolClient } from "pg";
import { runAtEnd } from "@/lib/db";
import { listBlockFiles } from "@/lib/links/derive";
import { ConversionError, openPage } from "./collab";
import { selectRevision } from "./content-sql";
import { UUID } from "./read";

/**
 * The files of pages that change their place: those that nothing else uses go along, all others stay
 * (app.move_page_files). What the pages show is known from app.page_file_usage only some seconds
 * after a change. Newer content is converted here, which can take seconds and belongs in front of
 * the transaction. Under the locks it is only checked whether that still holds.
 */

/** What a page showed at a revision that page_content does not hold yet. */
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
  /** Those that stay because something else uses them, as far as the actor sees them. */
  left: { id: string; name: string }[];
  /** How many more stay. */
  leftHidden: number;
};
export const NO_FILES: PageFiles = { moving: [], left: [], leftHidden: 0 };

/** How a caller wants the files to be treated. */
export type FileOptions = {
  /** From readPageFiles, for a caller that already has a transaction open when it moves. */
  read?: ReadPage[];
  /** Only these go along, each of them only if it would anyway: those that a move took, to take it back. */
  only?: string[];
};

/** A page has got newer content that concerns its files. Nothing was written. */
export const UNREAD = { status: "unread" } as const;

/** One transaction in which the pages are visible. */
type Within = <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;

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
  within: Within,
  selectPages: (client: PoolClient) => Promise<string[]>,
): Promise<ReadPage[]> {
  const unread = await within(async (client) =>
    selectUnread(client, await selectPages(client), []),
  );
  const read: ReadPage[] = [];
  for (const page of unread) {
    const stored = await within((client) => selectRevision(client, page));
    if (!stored) continue;
    const opened = stored.source && (await openPage(stored.source));
    // The files of a page that cannot be read stay where they are.
    const { content } = (
      opened?.ok ? JSON.parse(Buffer.from(opened.page).toString()) : {}
    ) as { content?: unknown[] };
    const found = listBlockFiles(content ?? []);
    read.push({
      page,
      revision: stored.current,
      blocks: [...new Set(found.map(({ block }) => block))],
      files: [...new Set(found.map(({ id }) => id))],
    });
  }
  return read;
}

const ATTEMPTS = 5;

/**
 * Runs what needs the files of pages, once with what the caller has read, else again as long as
 * somebody changes them in between. Throws a ConversionError when that does not end.
 */
export async function withPages<T extends { status: string }>(
  { read }: FileOptions,
  readNow: () => Promise<ReadPage[]>,
  run: (read: ReadPage[]) => Promise<T | typeof UNREAD>,
): Promise<T> {
  for (let left = read ? 1 : ATTEMPTS; left > 0; left--) {
    const result = await run(read ?? (await readNow()));
    if (result !== UNREAD) return result as T;
  }
  throw new ConversionError("conversion_busy");
}

type FileRow = { id: string; name: string | null; moves: boolean };

function toFiles(rows: FileRow[]): PageFiles {
  const left = rows.filter(({ moves }) => !moves);
  const seen = left.flatMap(({ id, name }) =>
    name === null ? [] : [{ id, name }],
  );
  return {
    moving: rows.filter(({ moves }) => moves).map(({ id }) => id),
    left: seen,
    leftHidden: left.length - seen.length,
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

/** From the outside in: after the lock of the tree and before that of any page. */
export async function lockPlaces(
  client: PoolClient,
  placeIds: string[],
): Promise<void> {
  await client.query("SELECT app.lock_places($1)", [placeIds]);
}

/**
 * Moves the files that go with the pages, which are locked and still in their old place. Null when
 * they are unread, then nothing was written.
 */
export async function movePageFiles(
  client: PoolClient,
  pages: string[],
  from: string,
  to: string,
  read: ReadPage[],
  only?: string[],
): Promise<PageFiles | null> {
  if ((await selectUnread(client, pages, read)).length > 0) return null;
  const { rows } = await client.query<FileRow>(
    `SELECT id, name, moves FROM app.move_page_files($1, $2, $3, $4, $5)
      ORDER BY lower(name), id`,
    [
      pages,
      from,
      to,
      JSON.stringify(read),
      only?.filter((id) => UUID.test(id)) ?? null,
    ],
  );
  return toFiles(rows);
}

/**
 * Deleted at the old place and new at the other, so its members learn nothing about where the files
 * went. Call it last.
 */
export async function recordMovedFiles(
  client: PoolClient,
  { moving }: PageFiles,
  from: string,
  to: string,
): Promise<void> {
  if (moving.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_moved_files($1, $2, $3)", [
      moving,
      from,
      to,
    ]);
  });
}
