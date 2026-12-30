import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { selectUnselectableFields } from "@/lib/fields/page-values";
import { recordMovedFiles } from "@/lib/files";
import {
  checkTarget,
  compareReaders,
  lockPlaces,
  selectNewHistoryReaders,
  type PlaceReader,
  type TargetRefusal,
} from "@/lib/places/target";
import { selectEndingShares } from "@/lib/shares/ending";
import {
  NO_PUBLIC_CHANGE,
  selectPublicChange,
} from "@/lib/shares/public-moving";
import { PAGES, previewPageFiles } from "./copy-files";
import {
  endOfLevel,
  lockEditorGroups,
  lockPages,
  recordMove,
  selectSource,
  selectSubtree,
  type PlaceMovePreview,
  type Source,
} from "./move";
import {
  movePageFiles,
  NO_FILES,
  Outdated,
  readPages,
  UNREAD,
  withPages,
  type PageFiles,
  type PreparedFiles,
} from "./move-files";
import { UUID, type PagePlace } from "./read";
import { PAGE_MOVE_MAX_NAMED, PAGE_MOVE_MAX_PAGES } from "./rules";
import { lockTreeOf, recordPage, refuseLeaving } from "./write";

/**
 * Moving several pages to one place, each with everything below it, all or nothing. They come to the
 * end of its top level in the order they are named in. Of a page and one below it the upper one counts.
 * The rules are those of movePageToPlace. A file that only pages of the selection show goes along, no
 * other one is copied.
 */

export type RefusedPage =
  | { id: string; reason: "not_found" | "forbidden" }
  | { id: string; reason: "version_conflict"; currentVersion: number };

export type PagesMoveRefusal =
  /** Which of the pages cannot move. Nothing was changed. */
  | { status: "refused"; pages: RefusedPage[] }
  | TargetRefusal
  | {
      status:
        | "archived"
        /** Only others may change one of the pages or one below them. */
        | "restricted"
        /** One of these is restricted, and the actor does not manage its place. */
        | "managers_only"
        /** With those below. */
        | "too_many_pages"
        /** None, or more than PAGE_MOVE_MAX_NAMED. */
        | "wrong_number";
    };

type NamedPage = { id: string; version?: number };
type Root = Source & { id: string };
/** What leaves one place. */
type Leaving = { placeId: string; roots: Root[]; ids: string[] };
type Plan = {
  status: "ok";
  workspaceId: string;
  /** The topmost pages that change their place, in their order. */
  roots: Root[];
  leaving: Leaving[];
};

/** Without the pages that lie below another one of them. */
export function selectTopmost<T extends { id: string }>(
  named: T[],
  below: Map<string, string[]>,
): T[] {
  const covered = new Set(
    named.flatMap(({ id }) => below.get(id)!.filter((other) => other !== id)),
  );
  return named.filter(({ id }) => !covered.has(id));
}

/** What the move would take along, or why it may not happen. Writes and locks nothing. */
async function selectPlan(
  client: PoolClient,
  pages: NamedPage[],
  target: PagePlace,
): Promise<Plan | PagesMoveRefusal> {
  const named = new Map(
    pages.map(({ id, version }) => [id.toLowerCase(), version]),
  );
  if (named.size === 0 || pages.length > PAGE_MOVE_MAX_NAMED) {
    return { status: "wrong_number" };
  }
  const found: Root[] = [];
  const refused: RefusedPage[] = [];
  for (const [id, version] of named) {
    const source = UUID.test(id)
      ? await selectSource(client, id)
      : { status: "not_found" as const };
    if (source.status !== "ok") {
      refused.push({ id, reason: source.status });
    } else if (version !== undefined && version !== source.version) {
      const currentVersion = source.version;
      refused.push({ id, reason: "version_conflict", currentVersion });
    } else found.push({ ...source, id });
  }
  if (refused.length > 0) return { status: "refused", pages: refused };
  const { workspaceId } = found[0]!;
  if (found.some((page) => page.workspaceId !== workspaceId)) {
    return { status: "place_not_found" };
  }
  const place = await checkTarget(
    client,
    workspaceId,
    target,
    found.map(({ placeId }) => placeId),
  );
  if (place.status !== "ok") return place;
  const targetId = target.id.toLowerCase();
  const moving = found.filter(({ placeId }) => placeId !== targetId);
  if (moving.length > 0 && place.archived) return { status: "archived" };

  const below = new Map<string, string[]>();
  for (const { id } of moving) below.set(id, await selectSubtree(client, id));
  const roots = selectTopmost(moving, below);
  const leaving = new Map<string, Leaving>();
  for (const root of roots) {
    const { placeId } = root;
    const group = leaving.get(placeId) ?? { placeId, roots: [], ids: [] };
    group.roots.push(root);
    group.ids.push(...below.get(root.id)!);
    leaving.set(placeId, group);
  }
  const groups = [...leaving.values()];
  if (
    groups.reduce((sum, { ids }) => sum + ids.length, 0) > PAGE_MOVE_MAX_PAGES
  ) {
    return { status: "too_many_pages" };
  }
  const refusal = await refuseLeaving(
    client,
    groups.flatMap(({ ids }) => ids),
  );
  if (refusal) return refusal;
  return { status: "ok", workspaceId, roots, leaving: groups };
}

/**
 * Reads what the pages show, in front of a transaction that moves them. Nothing for a move that will be
 * refused, which says why itself. Throws a ConversionError when there is no time for it.
 */
export async function preparePagesMove(
  actor: Actor,
  pages: NamedPage[],
  target: PagePlace,
): Promise<PreparedFiles> {
  const read = await readPages(
    PAGES,
    (fn) => withActingAccount(actor, fn),
    async (client) => {
      const plan = await selectPlan(client, pages, target);
      return plan.status === "ok" ? plan.leaving.flatMap(({ ids }) => ids) : [];
    },
  );
  return { read, copies: [], changes: [] };
}

const byId = <T extends { id: string }>(items: T[]): T[] => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];

/** Of pages that leave several places. A file lies in one of them. */
const joinFiles = (files: PageFiles[]): Omit<PageFiles, "copied"> => ({
  moving: files.flatMap(({ moving }) => moving),
  folders: Object.assign(
    {},
    ...files.map(({ folders }) => folders),
  ) as PageFiles["folders"],
  left: byId(files.flatMap(({ left }) => left)),
  leftHidden: files.reduce((sum, { leftHidden }) => sum + leftHidden, 0),
});

export type PagesMovePreview =
  Extract<PlaceMovePreview, { status: "ok" }> | PagesMoveRefusal;

/**
 * What moving the pages together would do, in the form of previewPageMove: people count who gain or lose
 * one of the pages. Refused like the move, changes nothing.
 */
export async function previewPagesMove(
  actor: Actor,
  pages: NamedPage[],
  target: PagePlace,
): Promise<PagesMovePreview> {
  const select = ({ read }: PreparedFiles) =>
    withActingAccount<PagesMovePreview | typeof UNREAD>(
      actor,
      async (client) => {
        const plan = await selectPlan(client, pages, target);
        if (plan.status !== "ok") return plan;
        const files = [];
        const newReaders: PlaceReader[] = [];
        const losingReaders: PlaceReader[] = [];
        const newHistoryReaders: PlaceReader[] = [];
        const shares = [];
        for (const { placeId, roots, ids } of plan.leaving) {
          const found = await previewPageFiles(client, ids, placeId, read);
          if (!found) return UNREAD;
          files.push(found);
          const readers = await compareReaders(client, placeId, target.id);
          newReaders.push(...readers.newReaders);
          losingReaders.push(...readers.losingReaders);
          newHistoryReaders.push(
            ...(await selectNewHistoryReaders(client, placeId, target.id)),
          );
          const tops = roots.map(({ id }) => id);
          shares.push(await selectEndingShares(client, tops, ids));
        }
        const total = shares.reduce((sum, ending) => sum + ending.total, 0);
        const all = plan.leaving.flatMap(({ ids }) => ids);
        return {
          status: "ok",
          pages: all.length,
          newReaders: byId(newReaders),
          losingReaders: byId(losingReaders),
          newHistoryReaders: byId(newHistoryReaders),
          losesAccess: losingReaders.length > 0 || total > 0,
          files: {
            ...joinFiles(files),
            // This move copies nothing.
            copied: [],
            copyable: 0,
            isTooMuchToCopy: false,
          },
          endingShares: {
            total,
            shares: shares.flatMap((ending) => ending.shares),
          },
          publicChange:
            plan.roots.length === 0
              ? NO_PUBLIC_CHANGE
              : await selectPublicChange(
                  client,
                  plan.roots.map(({ id }) => id),
                  all,
                  { placeId: target.id },
                ),
          unselectableFields: await selectUnselectableFields(
            client,
            all,
            target.id,
          ),
        };
      },
    );
  return (await withPages(
    actor,
    undefined,
    () => preparePagesMove(actor, pages, target),
    select,
  )) as PagesMovePreview;
}

export type MovePagesResult =
  | {
      status: "moved";
      /** The topmost pages that have a new place, in their order. */
      pages: string[];
      /** With everything below them. */
      total: number;
      files: PageFiles;
    }
  | PagesMoveRefusal;

/**
 * Moves the pages. Needs project.edit where each of them is and in the target, and project.manage where a
 * restricted one is or one that goes into or out of a personal area. prepared: for a caller that
 * already has a transaction open. Throws a ConversionError when there is no time to read the pages.
 */
export async function movePagesToPlace(
  actor: Actor,
  pages: { id: string; version: number }[],
  target: PagePlace,
  prepared?: PreparedFiles,
): Promise<MovePagesResult> {
  return (await withPages(
    actor,
    prepared,
    () => preparePagesMove(actor, pages, target),
    ({ read }) => move(actor, pages, target, read),
  )) as MovePagesResult;
}

function move(
  actor: Actor,
  pages: { id: string; version: number }[],
  target: PagePlace,
  read: PreparedFiles["read"],
): Promise<MovePagesResult | typeof UNREAD> {
  return withActingAccount(actor, async (client) => {
    // All pages that can move together lie in one workspace, which has one lock for its trees.
    const first = pages.find(({ id }) => UUID.test(id));
    if (first) await lockTreeOf(client, first.id);
    const found = await selectPlan(client, pages, target);
    if (found.status !== "ok") return found;
    const ids = found.leaving.flatMap((group) => group.ids);
    if (ids.length === 0) {
      return { status: "moved", pages: [], total: 0, files: NO_FILES };
    }
    await lockEditorGroups(
      client,
      found.roots.map(({ id }) => id),
    );
    await lockPlaces(client, [
      ...found.leaving.map(({ placeId }) => placeId),
      target.id,
    ]);
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT app.place_is_open($1) AS open",
      [target.id],
    );
    if (!rows[0]!.open) return { status: "archived" };
    await lockPages(client, ids);
    // A title changes under the lock of the tree, so the versions are still those of the plan.

    const files: PageFiles[] = [];
    for (const { placeId, ids: leaving } of found.leaving) {
      const taken = await movePageFiles(
        client,
        leaving,
        placeId,
        target.id,
        read,
      );
      if (!taken) {
        // Files of another place may have moved already.
        if (files.length > 0) throw new Outdated();
        return UNREAD;
      }
      files.push(taken);
    }
    await client.query("SELECT app.detach_trashed_subpages($1::uuid[])", [ids]);
    const roots = found.roots.map(({ id }) => id);
    // One statement: parent and subpages are compared when all rows have their new place.
    const moved = await client.query(
      `UPDATE page p
          SET place_id = $2,
              parent_id = CASE WHEN r.id IS NULL THEN p.parent_id END,
              position = COALESCE($4::numeric + r.n - 1, p.position)
         FROM page q LEFT JOIN unnest($3::uuid[]) WITH ORDINALITY AS r (id, n) ON r.id = q.id
        WHERE q.id = p.id AND p.id = ANY ($1::uuid[])`,
      [ids, target.id, roots, await endOfLevel(client, target.id, null)],
    );
    if (moved.rowCount !== ids.length) {
      throw new Error("Not every page of the subtrees was moved");
    }

    const { workspaceId } = found;
    for (const { placeId, roots: tops, ids: left } of found.leaving) {
      const parents = new Set(tops.flatMap(({ parentId }) => parentId ?? []));
      for (const parent of parents) {
        await recordPage(client, workspaceId, placeId, parent);
      }
      const versions = await client.query<{ id: string; version: number }>(
        "SELECT id, version FROM page WHERE id = ANY ($1::uuid[]) ORDER BY id",
        [left],
      );
      await recordMove(
        client,
        { workspaceId, placeId, parentId: null },
        target.id,
        versions.rows,
      );
    }
    for (const [i, { placeId }] of found.leaving.entries()) {
      await recordMovedFiles(client, files[i]!.moving, placeId, target.id);
    }
    return {
      status: "moved",
      pages: roots,
      total: ids.length,
      files: { ...joinFiles(files), copied: [] },
    };
  });
}
