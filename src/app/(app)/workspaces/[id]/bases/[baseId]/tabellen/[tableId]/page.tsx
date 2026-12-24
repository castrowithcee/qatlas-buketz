import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireBaseTables } from "../../base";
import { TableBar } from "../../table-bar";

export const metadata: Metadata = { title: "Tabelle – Buketz" };

export default async function BaseTablePage({
  params,
}: {
  params: Promise<{ id: string; baseId: string; tableId: string }>;
}) {
  const { id, baseId, tableId } = await params;
  const { base, tables, canManage } = await requireBaseTables(id, baseId);
  const table = tables.find((entry) => entry.id === tableId);
  if (!table) notFound();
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
    </>
  );
}
