import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireBaseTables } from "../../../base";
import { TableBar } from "../../../table-bar";
import { FieldList } from "./field-list";
import { loadShownFields } from "./shown-fields";

export const metadata: Metadata = { title: "Felder – Qatlas One" };

export default async function BaseFieldsPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string; tableId: string }>;
}) {
  const { id, baseId, tableId } = await params;
  const { actor, tables, canManage, takesChanges } = await requireBaseTables(
    id,
    baseId,
  );
  if (!tables.some((table) => table.id === tableId)) notFound();
  const manages = canManage && takesChanges;
  const shown = await loadShownFields(actor, baseId, tableId, manages);
  if (!shown) notFound();
  return (
    <>
      <h2 className="sr-only">
        Felder von {tables.find((table) => table.id === tableId)!.name}
      </h2>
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
        view="fields"
        canManage={manages}
      />
      <FieldList
        key={`fields-${tableId}`}
        workspaceId={id}
        baseId={baseId}
        tableId={tableId}
        {...shown}
        canManage={manages}
      />
    </>
  );
}
