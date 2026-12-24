import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { basePath } from "@/lib/auth/routes";
import { requireBaseTables } from "../../base";
import { CreateTableForm, TableList } from "../../table-forms";

export const metadata: Metadata = { title: "Tabellen verwalten – Buketz" };

export default async function ManageBaseTablesPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { base, tables, canManage } = await requireBaseTables(id, baseId);
  if (!canManage || base.archived) notFound();
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">Tabellen verwalten</h2>
      <TableList
        workspaceId={id}
        baseId={baseId}
        tables={tables.map(({ id, name, version }) => ({ id, name, version }))}
      />
      <CreateTableForm workspaceId={id} baseId={baseId} />
      <Link
        href={basePath(id, baseId)}
        className="text-muted hover:text-fg min-h-target inline-flex items-center self-start text-sm underline"
      >
        Zurück zu den Einträgen
      </Link>
    </section>
  );
}
