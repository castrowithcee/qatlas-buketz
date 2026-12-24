import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { baseTablePath } from "@/lib/auth/routes";
import { hasPlacePermission } from "@/lib/permissions";
import { requireBaseTables } from "../../base";
import { TableBar } from "../../table-bar";
import { loadTable } from "./data";
import { EntryTable } from "./entry-table";
import { ENTRIES_PER_PAGE, MAX_PAGES } from "./types";

export const metadata: Metadata = { title: "Tabelle – Buketz" };

/** How many pages the address asks for. */
function pagesOf(asked: string | string[] | undefined): number {
  const pages = Number(asked);
  return Number.isInteger(pages) ? Math.min(Math.max(pages, 1), MAX_PAGES) : 1;
}

export default async function BaseTablePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string; tableId: string }>;
  searchParams: Promise<{ seiten?: string | string[] }>;
}) {
  const { id, baseId, tableId } = await params;
  const { actor, base, tables, canManage } = await requireBaseTables(
    id,
    baseId,
  );
  const table = tables.find((entry) => entry.id === tableId);
  if (!table) notFound();
  const pages = pagesOf((await searchParams).seiten);
  const [data, mayEdit] = await Promise.all([
    loadTable(actor, baseId, tableId, pages),
    hasPlacePermission("base", actor, baseId, "project.edit"),
  ]);
  if (!data) notFound();
  const { hasMore, ...source } = data;
  return (
    <>
      <h2 className="sr-only">{table.name}</h2>
      {/* What acts on the table stands beside the switcher, its entries below. */}
      <TableBar
        key={tableId}
        workspaceId={id}
        baseId={baseId}
        tables={tables.map(({ id, name, description, version }) => ({
          id,
          name,
          description,
          version,
        }))}
        current={tableId}
        view="entries"
        canManage={canManage && !base.archived}
      />
      {table.description !== "" && (
        <p className="text-muted max-w-2xl text-sm wrap-anywhere whitespace-pre-wrap">
          {table.description}
        </p>
      )}
      <EntryTable
        key={`entries-${tableId}`}
        source={{
          ...source,
          place: {
            accountId: actor.accountId,
            workspaceId: id,
            baseId,
            tableId,
          },
          canEdit: mayEdit && !base.archived,
        }}
        more={
          !hasMore
            ? null
            : pages < MAX_PAGES
              ? {
                  href: `${baseTablePath(id, baseId, tableId)}?seiten=${pages + 1}`,
                }
              : { limit: MAX_PAGES * ENTRIES_PER_PAGE }
        }
      />
    </>
  );
}
