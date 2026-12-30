import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { EmptyState } from "@/app/_ui/empty-state";
import { baseTablePath } from "@/lib/auth/routes";
import { requireBase } from "../base";
import { CreateTableForm } from "../table-forms";

export const metadata: Metadata = { title: "Tabellen – Qatlas One" };

/** The empty state of a base without tables. */
export default async function BaseTablesPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { base, canManage, takesChanges } = await requireBase(id, baseId);
  const first = base.tables[0];
  if (first) redirect(baseTablePath(id, baseId, first.id));
  return (
    <EmptyState
      title="Noch keine Tabellen"
      action={
        canManage &&
        takesChanges && <CreateTableForm workspaceId={id} baseId={baseId} />
      }
    >
      Eine Tabelle sammelt Einträge einer Art, etwa Geräte oder Kunden.
    </EmptyState>
  );
}
