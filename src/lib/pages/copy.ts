import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { selectActive } from "@/lib/catalogs";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import type { FieldValues } from "@/lib/fields/values";
import {
  areCurrent,
  copyContents,
  CopyError,
  discardCopies,
  recordCopies,
  releaseCopies,
  selectCopyable,
  type FileCopy,
} from "@/lib/files";
import { replaceByText, toJson } from "@/lib/import/pages/archive-targets";
import { errorFields, log } from "@/lib/log";
import {
  checkTarget,
  lockPlaces,
  type TargetRefusal,
} from "@/lib/places/target";
import {
  addSymbol,
  getSymbolForExport,
  type ExportedSymbol,
} from "@/lib/symbols";
import { ConversionError, openPage, type Target } from "./collab";
import { keyOf } from "./collab/targets";
import { prepareNewBlocks } from "./content-import";
import { selectRevision } from "./content-sql";
import { selectTitles } from "./content-titles";
import type { NewContent } from "./content-write";
import type { Page } from "./format/types";
import { visitTargets } from "./format/visit-targets";
import { selectSubtree } from "./move";
import { selectTopmost } from "./move-many";
import {
  isPageOf,
  labelsSql,
  PAGE_FIELD_VALUES,
  PAGE_LABEL_IDS,
  UUID,
  type PagePlace,
} from "./read";
import {
  COPY_MAX_BYTES,
  COPY_MAX_FILES,
  COPY_MAX_PAGES,
  PAGE_MOVE_MAX_NAMED,
} from "./rules";
import { createPage, mayAddBelow } from "./write";

/**
 * Copying pages into a place, each with everything below it, all or nothing. A copy is new work of the
 * actor with title, labels, values of fields, symbol and current content. Versions, history, shares and protection stay with
 * the original. The files that the pages show are copied too, everything else they point to stays the
 * same, and what the actor does not see becomes a text. Needs project.view where the pages are and
 * project.edit in the target. Reading, converting and copying comes in front of the transaction.
 */

export type PagesCopyRefusal =
  | {
      status:
        /** One of them does not exist for the actor. */
        | "not_found"
        | "archived"
        /** Below the parent only others may add pages. */
        | "restricted"
        | "unknown_parent"
        /** With those below more than COPY_MAX_PAGES. */
        | "too_many_pages"
        /** None, or more than PAGE_MOVE_MAX_NAMED. */
        | "wrong_number"
        /** More than COPY_MAX_FILES or COPY_MAX_BYTES. */
        | "too_much_to_copy"
        /** One of the pages is too large or of a newer format. */
        | "pages_unchangeable"
        /** The storage failed. */
        | "copy_failed";
    }
  | TargetRefusal;

export type Original = {
  id: string;
  placeId: string;
  /** Among the pages, null for one that was named. */
  parentId: string | null;
  title: string;
  labels: string[];
  customFields: FieldValues;
};
/** Each behind its parent and those in front of it. */
type Plan = { status: "ok"; workspaceId: string; pages: Original[] };

/** These pages and those below them, as far as they are in all, each behind its parent and those in front of it. */
export async function selectOriginals(
  client: PoolClient,
  roots: { id: string }[],
  all: string[],
): Promise<Original[]> {
  const { rows } = await client.query<Original>(
    `SELECT p.id, p.place_id AS "placeId", p.parent_id AS "parentId", p.title,
            ${labelsSql(PAGE_LABEL_IDS)} AS labels, ${PAGE_FIELD_VALUES} AS "customFields"
       FROM page p WHERE p.id = ANY ($1::uuid[]) ORDER BY p.position, p.id`,
    [all],
  );
  const children = Map.groupBy(rows, ({ parentId }) => parentId);
  // One that was just deleted is missing.
  const pages: Original[] = roots.flatMap(({ id }) => {
    const row = rows.find((it) => it.id === id);
    return row ? [{ ...row, parentId: null }] : [];
  });
  // Grows while it is walked through.
  for (const { id } of pages) pages.push(...(children.get(id) ?? []));
  return pages;
}

export type OpenedOriginal = { page: Page; targets: Target[] };

/** The current content of each of the pages. Throws a ConversionError when there is no time to read them. */
export async function openOriginals(
  actor: Actor,
  pageIds: string[],
): Promise<
  | { status: "ok"; opened: OpenedOriginal[] }
  | { status: "not_found" | "pages_unchangeable" }
> {
  const opened: OpenedOriginal[] = [];
  for (const id of pageIds) {
    const stored = await withActingAccount(actor, (client) =>
      selectRevision(client, id),
    );
    if (!stored) return { status: "not_found" };
    const result = stored.source && (await openPage(stored.source));
    if (!result?.ok) return { status: "pages_unchangeable" };
    const page = JSON.parse(new TextDecoder().decode(result.page)) as Page;
    opened.push({ page, targets: result.targets });
  }
  return { status: "ok", opened };
}

async function selectPlan(
  client: PoolClient,
  named: string[],
  target: PagePlace,
): Promise<Plan | PagesCopyRefusal> {
  if (named.length === 0 || named.length > PAGE_MOVE_MAX_NAMED) {
    return { status: "wrong_number" };
  }
  const ids = [...new Set(named.map((id) => id.toLowerCase()))];
  if (!ids.every((id) => UUID.test(id))) return { status: "not_found" };
  const { rows: found } = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM page WHERE id = ANY ($1::uuid[])`,
    [ids],
  );
  if (found.length < ids.length) return { status: "not_found" };
  const { workspaceId } = found[0]!;
  if (found.some((page) => page.workspaceId !== workspaceId)) {
    return { status: "place_not_found" };
  }
  const place = await checkTarget(client, workspaceId, target, []);
  if (place.status !== "ok") return place;
  if (place.archived) return { status: "archived" };

  const below = new Map<string, string[]>();
  for (const id of ids) below.set(id, await selectSubtree(client, id));
  const roots = selectTopmost(
    ids.map((id) => ({ id })),
    below,
  );
  const all = roots.flatMap(({ id }) => below.get(id)!);
  if (all.length > COPY_MAX_PAGES) return { status: "too_many_pages" };
  const pages = await selectOriginals(client, roots, all);
  return { status: "ok", workspaceId, pages };
}

type Copy = Original & { content: NewContent; symbol: ExportedSymbol | null };
export type PreparedPagesCopy = {
  status: "prepared";
  workspaceId: string;
  named: string[];
  target: PagePlace;
  /** The page of the target below which the copies go, null for its top. */
  parentId: string | null;
  pages: Copy[];
  files: FileCopy[];
};

/** The content with the copies of its files, and what it points to then. */
function contentOfCopy(
  page: Page,
  copyOf: ReadonlyMap<string, string>,
  seen: ReadonlySet<string>,
  names: ReadonlyMap<string, string>,
): { json: string; newTargets: Target[] } {
  const newTargets: Target[] = [];
  visitTargets(page.content ?? [], (place) => {
    const { node, attribute, kind } = place;
    const copy =
      kind === "file" ? copyOf.get(place.id.toLowerCase()) : undefined;
    const target = { kind, id: copy ?? place.id };
    if (copy === undefined && !seen.has(keyOf(target))) {
      return replaceByText(place, names.get(keyOf(target)) ?? null);
    }
    node.attrs[attribute] = target.id;
    newTargets.push(target);
  });
  return { json: toJson(page), newTargets };
}

/**
 * Everything that copyPages needs. Whoever calls it passes the files on to discardCopies in the end.
 * Throws a ConversionError when there is no time to read the pages.
 */
export async function preparePagesCopy(
  actor: Actor,
  named: string[],
  target: PagePlace,
  parentId: string | null = null,
): Promise<PreparedPagesCopy | PagesCopyRefusal> {
  const plan = await withActingAccount(actor, (client) =>
    selectPlan(client, named, target),
  );
  if (plan.status !== "ok") return plan;
  const originals = await openOriginals(
    actor,
    plan.pages.map(({ id }) => id),
  );
  if (originals.status !== "ok") return originals;
  const { opened } = originals;
  const targets = opened.flatMap((page) => page.targets);
  const { seen, names, sources } = await withActingAccount(
    actor,
    async (client) => {
      const each = [...new Map(targets.map((it) => [keyOf(it), it])).values()];
      const titles = await selectTitles(client, target.id, each);
      // Whoever does not see the target cannot be mentioned there, only named.
      const accounts = each.filter(({ kind }) => kind === "account");
      const names = new Map<string, string>();
      for (const placeId of new Set(plan.pages.map((page) => page.placeId))) {
        for (const it of await selectTitles(client, placeId, accounts)) {
          if (it.title !== null) names.set(keyOf(it), it.title);
        }
      }
      const visible = titles.filter(({ title }) => title !== null);
      const shown = visible.filter(({ kind }) => kind === "file");
      const elsewhere = await client.query<{ id: string }>(
        "SELECT id FROM file WHERE id = ANY ($1::uuid[]) AND place_id <> $2",
        [shown.map(({ id }) => id), target.id],
      );
      return {
        seen: new Set(visible.map(keyOf)),
        names,
        sources: await selectCopyable(
          client,
          elsewhere.rows.map(({ id }) => id),
        ),
      };
    },
  );
  if (
    sources.length > COPY_MAX_FILES ||
    sources.reduce((sum, { size }) => sum + size, 0) > COPY_MAX_BYTES
  ) {
    return { status: "too_much_to_copy" };
  }
  const active = await withActingAccount(actor, (client) =>
    selectActive(client, "labels", plan.workspaceId, [
      ...new Set(plan.pages.flatMap(({ labels }) => labels)),
    ]),
  );
  let files: FileCopy[];
  try {
    files = await copyContents(
      actor,
      target.id,
      sources.map(({ id }) => id),
    );
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    log("error", "files of a page not copied", errorFields(error.cause));
    return { status: "copy_failed" };
  }
  let isReady = false;
  try {
    const copyOf = new Map(files.map(({ source, id }) => [source, id]));
    const pages: Copy[] = [];
    for (const [i, original] of plan.pages.entries()) {
      const prepared = await prepareNewBlocks(
        contentOfCopy(opened[i]!.page, copyOf, seen, names),
      );
      if (prepared.status !== "prepared") {
        return { status: "pages_unchangeable" };
      }
      pages.push({
        ...original,
        // One that is not in use any more takes no new page.
        labels: original.labels.filter((id) => active.has(id)),
        content: prepared.content,
        symbol: await getSymbolForExport(actor, original.id),
      });
    }
    isReady = true;
    const { workspaceId } = plan;
    return {
      status: "prepared",
      ...{ workspaceId, named, target, parentId, pages, files },
    };
  } finally {
    if (!isReady) await discardCopies(actor, files);
  }
}

export type CopyPagesResult =
  | {
      status: "copied";
      /** The copies of the topmost pages, in their order. */
      pages: { source: string; id: string }[];
      /** With everything below them. */
      total: number;
      files: number;
    }
  | PagesCopyRefusal;

/** Throws a ConversionError when something has changed since it was prepared. */
export function copyPages(
  actor: Actor,
  { workspaceId, named, target, parentId, pages, files }: PreparedPagesCopy,
): Promise<CopyPagesResult> {
  return withSharedTransaction(actor, async (client) => {
    await client.query("SELECT app.lock_page_tree($1)", [workspaceId]);
    // The rights may have ended meanwhile.
    const plan = await selectPlan(client, named, target);
    if (plan.status !== "ok") return plan;
    if (parentId !== null && !(await isPageOf(client, target.id, parentId))) {
      return { status: "unknown_parent" as const };
    }
    if (!(await mayAddBelow(client, parentId))) {
      return { status: "restricted" as const };
    }
    await lockPlaces(client, [target.id]);
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT app.place_is_open($1) AS open",
      [target.id],
    );
    if (!rows[0]!.open) return { status: "archived" as const };
    const there = new Set(plan.pages.map(({ id }) => id));
    if (
      pages.some(({ id }) => !there.has(id)) ||
      !(await areCurrent(client, files))
    ) {
      throw new ConversionError("conversion_busy");
    }
    await releaseCopies(client, files, target.id);
    const copyOf = new Map<string, string>();
    for (const page of pages) {
      const { title, labels, customFields, content, symbol } = page;
      const created = await createPage(actor, target, {
        ...{ title, labels, copiedFields: customFields, content },
        parentId: page.parentId === null ? parentId : copyOf.get(page.parentId),
      });
      // It pointed to something that has gone since.
      if (created.status === "unknown_target") {
        throw new ConversionError("conversion_busy");
      }
      if (created.status !== "created") {
        throw new Error(`A page was not copied: ${created.status}`);
      }
      const { id } = created.page;
      copyOf.set(page.id, id);
      if (symbol) {
        const image = symbol.image?.content ?? null;
        await addSymbol(actor, { kind: "page", id }, symbol, image);
      }
    }
    await recordCopies(
      client,
      files.map(({ id }) => id),
    );
    return {
      status: "copied" as const,
      pages: pages
        .filter((page) => page.parentId === null)
        .map(({ id }) => ({ source: id, id: copyOf.get(id)! })),
      total: pages.length,
      files: files.length,
    };
  });
}
