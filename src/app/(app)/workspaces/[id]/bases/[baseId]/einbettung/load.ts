import type { Actor } from "@/lib/auth/actor";
import {
  listBaseTables,
  resolveBaseOptions,
  resolveShownBase,
  type ShownBase,
} from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { maxFileBytes } from "@/lib/files";
import {
  getPagePublicBases,
  type PublicBaseStand,
} from "@/lib/shares/public-bases";
import {
  loadFields,
  loadFirst,
  loadFirstChart,
  loadViews,
  type FirstEntries,
} from "../tabellen/[tableId]/data";
import type { EntryField } from "../tabellen/[tableId]/types";
import {
  fitted,
  missingNotes,
  pagePresentation,
  readAddress,
  type PagePresentation,
} from "../tabellen/[tableId]/view-options";

/** A base in a block of a page, with the first entries of what it shows. */
export type EmbeddedBase = Omit<ShownBase, "view"> & {
  accountId: string;
  view: Pick<ShownBase["view"], "kind" | "id" | "name" | "version">;
  /** Null for a base without a table. */
  shown: {
    fields: EntryField[];
    options: BaseViewOptions;
    presentation: PagePresentation;
    /** What the view names and the table no longer has, in words. */
    missing: string[];
    first: FirstEntries | "too_slow";
  } | null;
  maxBytes: number;
  /** Of the block on a public page, for who manages the page or the base. Missing for everybody else. */
  publicStand?: PublicBaseStand;
};

const STANDS = ["withheld", "differs", "public", "private"] as const;
/** By several links it can be public in several ways. What needs somebody goes first. */
async function loadStand(
  actor: Actor,
  pageId: string,
  { baseId, viewId }: { baseId: string; viewId?: string },
) {
  const found = await getPagePublicBases(actor, pageId, {
    baseId: baseId.toLowerCase(),
    viewId: viewId?.toLowerCase() ?? null,
  });
  return STANDS.find((one) => found?.some(({ stand }) => stand === one));
}

/** What a query of the address of the table shows, as far as the table has it. */
export async function readShown(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: string,
) {
  const asked = readAddress(new URLSearchParams(query));
  // The usual one goes without saying.
  const presentation = asked.presentation ?? "table";
  const [fields, resolved] = await Promise.all([
    loadFields(actor, baseId, tableId),
    resolveBaseOptions(actor, baseId, tableId, asked.options, presentation),
  ]);
  return (
    fields &&
    resolved && {
      fields,
      presentation,
      options: fitted(resolved.options, fields, presentation),
    }
  );
}

/**
 * Null when the actor does not see the base, which the page changes nothing about. `query`: in place of
 * what the view holds.
 */
export async function loadEmbedded(
  actor: Actor,
  pageId: string,
  named: { baseId: string; viewId?: string },
  query: string | null,
): Promise<EmbeddedBase | null> {
  const found = await resolveShownBase(actor, pageId, named);
  if (!found) return null;
  const { view, table, ...rest } = found;
  const { kind, id, name, version } = view;
  const answer = {
    ...rest,
    table,
    accountId: actor.accountId,
    view: { kind, id, name, version },
    maxBytes: maxFileBytes(),
    publicStand: await loadStand(actor, pageId, named),
  };
  if (!table) return { ...answer, shown: null };
  const baseId = found.base.id;
  const presentation = pagePresentation(view.presentation);
  const fields =
    query === null ? await loadFields(actor, baseId, table.id) : null;
  const shown =
    query === null
      ? fields && {
          fields,
          presentation,
          options: fitted(view.options, fields, presentation),
        }
      : await readShown(actor, baseId, table.id, query);
  const firstOf =
    shown && ([actor, baseId, table.id, shown.options, shown.fields] as const);
  const first =
    firstOf &&
    (shown.presentation === "chart"
      ? await loadFirstChart(...firstOf)
      : await loadFirst(...firstOf, null, shown.presentation === "board"));
  // Lost in between.
  if (!first) return null;
  const missing =
    query === null
      ? missingNotes(view.ignored, shown.fields, shown.presentation)
      : [];
  return { ...answer, shown: { ...shown, missing, first } };
}

/** What a block can show of a base: its tables, and of one of them the saved views. */
export async function loadChoices(
  actor: Actor,
  baseId: string,
  tableId?: string,
) {
  const page = await listBaseTables(actor, baseId, { limit: 500, after: null });
  if (!page) return null;
  const tables = page.items.map(({ id, name }) => ({ id, name }));
  const table = tables.find(({ id }) => id === tableId) ?? tables[0] ?? null;
  const fields = table && (await loadFields(actor, baseId, table.id));
  const views =
    fields && (await loadViews(actor, baseId, table.id, fields, ""));
  return {
    tables,
    tableId: table?.id ?? null,
    views: (views ?? []).map(({ id, name, shared, presentation, href }) => ({
      id,
      name,
      shared,
      presentation,
      query: href,
    })),
  };
}
export type BaseChoices = NonNullable<Awaited<ReturnType<typeof loadChoices>>>;
