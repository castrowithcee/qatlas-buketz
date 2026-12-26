import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  copyContents,
  CopyError,
  discardCopies,
  releaseCopies,
  selectCopyable,
  type CopySource,
} from "@/lib/files";
import { errorFields, log } from "@/lib/log";
import { openPage, relinkFiles } from "./collab";
import { selectRevision } from "./content-sql";
import { storePrepared, type PreparedChange } from "./content-write";
import {
  Outdated,
  readPages,
  selectPageFiles,
  shownAt,
  type CopyRefusal,
  type FileHolders,
  type PageChange,
  type PageFiles,
  type PreparedFiles,
  type ReadPage,
  type Within,
} from "./move-files";
import type { PagePlace } from "./read";
import { COPY_MAX_BYTES, COPY_MAX_FILES, COPY_MAX_PAGES } from "./rules";

/**
 * Copies of the files that stay behind when pages change their place. The contents are copied and the
 * blocks that show them converted in front of the transaction. Within it the copies become files of
 * the new place, and each page gets its change like any other write of the actor. Whatever is
 * different by then ends the transaction, and all of it is prepared again.
 */

export const PAGES: FileHolders<PreparedChange> = {
  async read(within, page) {
    const stored = await within((client) => selectRevision(client, page));
    if (!stored) return null;
    const opened = stored.source && (await openPage(stored.source));
    // The files of a page that cannot be read stay where they are.
    const json = opened?.ok ? Buffer.from(opened.page).toString() : "{}";
    return shownAt(page, stored.current, json);
  },
  async relink(within, page, files) {
    const stored = await within((client) => selectRevision(client, page));
    if (!stored) return null;
    if (!stored.source) return "refused";
    const result = await relinkFiles({ base: stored.source, files });
    if (!result.ok) return "refused";
    const { change, converted, plan, newTargets } = result;
    const shown = shownAt(page, stored.current, change?.after ?? result.page);
    // Within a block that only a newer version of the app knows.
    if (files.some(([source]) => shown.files.includes(source))) {
      return "refused";
    }
    return {
      read: shownAt(page, stored.current, result.page),
      change: change && {
        base: stored.current,
        converted,
        change,
        plan,
        newTargets,
        changes: [],
        notes: [],
        omittedNotes: 0,
      },
    };
  },
  async store(client, actor, page, change) {
    const { status } = await storePrepared(client, actor, page, change);
    return status === "stored";
  },
};

type CopyPlan = {
  sources: CopySource[];
  /** Those that show one of them. */
  pages: string[];
  /** One of these pages must not be changed. */
  isLocked: boolean;
  isTooMuch: boolean;
};

async function planCopies(
  client: PoolClient,
  pages: string[],
  left: PageFiles["left"],
  read: ReadPage[],
): Promise<CopyPlan> {
  const sources = await selectCopyable(
    client,
    left.map(({ id }) => id),
  );
  const { rows } = await client.query<{ id: string; isLocked: boolean }>(
    `SELECT s.id, COALESCE(p.protection = 'locked', false) AS "isLocked"
       FROM app.pages_showing($1, $2, $3) AS s (id) LEFT JOIN page p ON p.id = s.id`,
    [pages, sources.map(({ id }) => id), JSON.stringify(read)],
  );
  return {
    sources,
    pages: rows.map(({ id }) => id),
    isLocked: rows.some(({ isLocked }) => isLocked),
    isTooMuch:
      sources.length > COPY_MAX_FILES ||
      rows.length > COPY_MAX_PAGES ||
      sources.reduce((sum, { size }) => sum + size, 0) > COPY_MAX_BYTES,
  };
}

export type PageFilesPreview = PageFiles & {
  /** How many of those left can be copied: the ones with a released version. */
  copyable: number;
  /** Then none is copied. */
  isTooMuchToCopy: boolean;
};
export const NO_FILES_PREVIEW: PageFilesPreview = {
  moving: [],
  folders: {},
  left: [],
  leftHidden: 0,
  copied: [],
  copyable: 0,
  isTooMuchToCopy: false,
};

/** Like selectPageFiles, with what could be copied. */
export async function previewPageFiles(
  client: PoolClient,
  pages: string[],
  placeId: string,
  read: ReadPage[],
): Promise<PageFilesPreview | null> {
  const files = await selectPageFiles(client, pages, placeId, read);
  if (!files) return null;
  const plan = await planCopies(client, pages, files.left, read);
  return {
    ...files,
    copyable: plan.sources.length,
    isTooMuchToCopy: plan.isTooMuch,
  };
}

/** The pages that are about to leave a place, null when nothing will move. */
export type SelectLeaving = (
  client: PoolClient,
) => Promise<{ from: string; pages: string[] } | null>;

/**
 * Everything that takes time before pages move: reading what they show, and with `target` the copies
 * for it. `known` holds copies of an earlier attempt, which are used again. The caller releases or
 * discards those of the answer.
 */
export async function prepareFiles<Change>(
  holders: FileHolders<Change>,
  actor: Actor,
  within: Within,
  select: SelectLeaving,
  target: PagePlace | null,
  { copies: known }: Pick<PreparedFiles, "copies"> = { copies: [] },
): Promise<PreparedFiles<Change> | CopyRefusal> {
  const read = await readPages(
    holders,
    within,
    async (client) => (await select(client))?.pages ?? [],
  );
  const nothing = { read, copies: [], changes: [] };
  if (!target) return nothing;
  const plan = await within(async (client) => {
    const leaving = await select(client);
    if (!leaving) return null;
    const { pages, from } = leaving;
    const files = await selectPageFiles(client, pages, from, read);
    return files && planCopies(client, pages, files.left, read);
  });
  // The move refuses it itself, or finds that it has to be prepared again.
  if (!plan) return nothing;
  if (plan.isTooMuch) return { status: "too_much_to_copy" };
  if (plan.isLocked) return { status: "pages_locked" };

  const reused = known.filter(({ source, version }) =>
    plan.sources.some((it) => it.id === source && it.version === version),
  );
  const missing = plan.sources.filter(
    ({ id }) => !reused.some(({ source }) => source === id),
  );
  let added;
  try {
    added = await copyContents(
      actor,
      target.id,
      missing.map(({ id }) => id),
    );
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    log("error", "files of a page not copied", errorFields(error.cause));
    return { status: "copy_failed" };
  }
  const copies = [...reused, ...added];
  let isReady = false;
  try {
    const changed = await relinkPages(holders, within, plan.pages, copies);
    if (!changed) return { status: "pages_unchangeable" };
    const pages = new Map(
      [...read, ...changed.read].map((shown) => [shown.page, shown]),
    );
    isReady = true;
    return { read: [...pages.values()], copies, changes: changed.changes };
  } finally {
    if (!isReady) await discardCopies(actor, added);
  }
}

/** The change of each page that lets it show the copies. Null when a page cannot be changed. */
async function relinkPages<Change>(
  holders: FileHolders<Change>,
  within: Within,
  pages: string[],
  copies: PreparedFiles["copies"],
): Promise<{ read: ReadPage[]; changes: PageChange<Change>[] } | null> {
  const files = copies.map(({ source, id }): [string, string] => [source, id]);
  const read: ReadPage[] = [];
  const changes: PageChange<Change>[] = [];
  for (const page of pages) {
    const result = await holders.relink(within, page, files);
    if (result === "refused") return null;
    if (!result) continue;
    read.push(result.read);
    if (result.change) changes.push({ page, change: result.change });
  }
  return { read, changes };
}

const isSame = (one: string[], other: string[]) =>
  [...one].sort().join() === [...other].sort().join();

/**
 * Makes the copies files of the place that the pages have moved to, and lets the pages show them.
 * Returns the ids of the copies. Throws Outdated when that is not what was prepared.
 */
export async function storeCopies<Change>(
  { store }: FileHolders<Change>,
  client: PoolClient,
  actor: Actor,
  placeId: string,
  pages: string[],
  { left }: PageFiles,
  { read, copies, changes }: PreparedFiles<Change>,
): Promise<string[]> {
  const plan = await planCopies(client, pages, left, read);
  if (
    plan.isLocked ||
    !isSame(
      plan.sources.map(({ id, version }) => `${id} ${version}`),
      copies.map(({ source, version }) => `${source} ${version}`),
    ) ||
    !isSame(
      plan.pages,
      changes.map(({ page }) => page),
    )
  ) {
    throw new Outdated();
  }
  await releaseCopies(client, copies, placeId);
  for (const { page, change } of changes) {
    if (!(await store(client, actor, page, change))) throw new Outdated();
  }
  return copies.map(({ id }) => id);
}
