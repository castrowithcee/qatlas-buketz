import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { BoardDocument } from "@/lib/boards/format";
import { selectRevision as selectBoard } from "@/lib/boards/content-sql";
import { withActingAccount } from "@/lib/db";
import type { FieldType } from "@/lib/fields/value";
import {
  openOriginals,
  selectOriginals,
  type Original,
} from "@/lib/pages/copy";
import { selectSubtree } from "@/lib/pages/move";
import { COPY_MAX_PAGES } from "@/lib/pages/rules";
import { getSymbolForExport } from "@/lib/symbols";
import type { BoardPart, PagePart } from "./parts";

/**
 * Reads pages and boards as the actor sees them now, as parts that still have the ids of the originals. What does not
 * belong to a template stays out: no comment, version, review, share or restriction is read, and of the fields neither
 * people nor dates. The mentions in the text go when the parts get their own ids, see relink.ts.
 */

export const LEFT_OUT: FieldType[] = ["person", "date"];

export type GatherRefusal = {
  status:
    | "not_found"
    /** With those below more than COPY_MAX_PAGES. */
    | "too_many_pages"
    /** More than TEMPLATE_MAX_TASKS or TEMPLATE_MAX_BOARDS. */
    | "too_many_tasks"
    | "too_many_boards"
    /** More than TEMPLATE_MAX_FIELDS or TEMPLATE_MAX_APPS. */
    | "too_many_fields"
    | "too_many_apps"
    /** More than TEMPLATE_MAX_ENTRIES in one of the tables, or all of them longer than TEMPLATE_ENTRIES_MAX_BYTES. */
    | "too_many_entries"
    | "entries_too_large"
    /** One of the pages is too large, damaged or of a newer format. */
    | "unreadable";
};

async function selectFieldTypes(
  client: PoolClient,
  pages: Original[],
): Promise<Map<string, FieldType>> {
  const ids = pages.flatMap(({ customFields }) => Object.keys(customFields));
  const { rows } = await client.query<{ id: string; type: FieldType }>(
    "SELECT id, type FROM field_definition WHERE id = ANY ($1::uuid[])",
    [[...new Set(ids)]],
  );
  return new Map(rows.map(({ id, type }) => [id, type]));
}

/** The pages, on demand with all below them, each behind its parent. Throws a ConversionError when there is no time. */
export async function gatherPages(
  actor: Actor,
  rootIds: string[],
  { withSubpages }: { withSubpages: boolean },
): Promise<{ status: "ok"; parts: PagePart[] } | GatherRefusal> {
  const found = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query(
      "SELECT 1 FROM page WHERE id = ANY ($1::uuid[])",
      [rootIds],
    );
    if (rows.length < rootIds.length) return { status: "not_found" as const };
    const all: string[] = [];
    for (const id of rootIds) {
      all.push(...(withSubpages ? await selectSubtree(client, id) : [id]));
      if (all.length > COPY_MAX_PAGES) break;
    }
    if (all.length > COPY_MAX_PAGES) {
      return { status: "too_many_pages" as const };
    }
    const roots = rootIds.map((id) => ({ id }));
    const pages = await selectOriginals(client, roots, all);
    if (pages.length < rootIds.length) return { status: "not_found" as const };
    const types = await selectFieldTypes(client, pages);
    return { status: "ok" as const, pages, types };
  });
  if (found.status !== "ok") return found;
  const { pages, types } = found;
  const read = await openOriginals(
    actor,
    pages.map(({ id }) => id),
  );
  if (read.status === "pages_unchangeable") return { status: "unreadable" };
  if (read.status !== "ok") return { status: "not_found" };
  const parts: PagePart[] = [];
  for (const [i, { id, parentId, title, ...page }] of pages.entries()) {
    parts.push({
      ...{ kind: "page", id, parentId, title },
      labels: page.labels,
      fields: Object.entries(page.customFields).flatMap(([field, value]) => {
        const type = types.get(field);
        return type && !LEFT_OUT.includes(type)
          ? [{ id: field, type, value }]
          : [];
      }),
      symbol: await getSymbolForExport(actor, id),
      page: read.opened[i]!.page,
    });
  }
  return { status: "ok", parts };
}

/** Throws a BoardStateError when what is stored cannot be read. */
export async function gatherBoards(
  actor: Actor,
  boardIds: string[],
): Promise<{ status: "ok"; parts: BoardPart[] } | GatherRefusal> {
  const parts: BoardPart[] = [];
  for (const id of boardIds) {
    const stored = await withActingAccount(actor, (client) =>
      selectBoard(client, id),
    );
    if (!stored) return { status: "not_found" };
    const { name, look, updates } = stored;
    parts.push({
      ...{ kind: "board", id, parentId: null, title: name, look },
      symbol: await getSymbolForExport(actor, id),
      elements: BoardDocument.load(updates).all(),
    });
  }
  return { status: "ok", parts };
}
