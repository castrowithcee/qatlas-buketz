import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmptyState } from "@/app/_ui/empty-state";
import { getBaseDiagram } from "@/lib/bases";
import { requireBase } from "../base";
import { Relations } from "./relations";

export const metadata: Metadata = { title: "Beziehungen – Buketz" };

export default async function BaseRelationsPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor } = await requireBase(id, baseId);
  const diagram = await getBaseDiagram(actor, baseId);
  if (!diagram) notFound();
  if (!diagram.tables.length) {
    return (
      <EmptyState title="Noch keine Tabellen">
        Sobald die Base Tabellen hat, zeigt diese Seite, wie sie zusammenhängen.
      </EmptyState>
    );
  }
  return <Relations workspaceId={id} baseId={baseId} diagram={diagram} />;
}
