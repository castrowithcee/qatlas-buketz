import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmptyState } from "@/app/_ui/empty-state";
import type { Actor } from "@/lib/auth/actor";
import { getBase, getBaseDiagram, type BaseDiagram } from "@/lib/bases";
import { hasPlacePermission } from "@/lib/permissions";
import { requireBase } from "../base";
import { RelationsEditor } from "./relations-editor";

export const metadata: Metadata = { title: "Beziehungen – Qatlas One" };

/** The link fields of the diagram whose base the account manages and which takes changes from it. */
async function editableFields(actor: Actor, diagram: BaseDiagram) {
  const bases = new Set(diagram.tables.map(({ baseId }) => baseId));
  const open = new Set<string>();
  await Promise.all(
    [...bases].map(async (id) => {
      const [manages, base] = await Promise.all([
        hasPlacePermission("base", actor, id, "project.manage"),
        getBase(actor, id),
      ]);
      if (manages && base?.isOpen && !base.archived) open.add(id);
    }),
  );
  const tables = new Set(
    diagram.tables.filter(({ baseId }) => open.has(baseId)).map(({ id }) => id),
  );
  return diagram.relations
    .filter(({ tableId }) => tables.has(tableId))
    .map(({ fieldId }) => fieldId);
}

export default async function BaseRelationsPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor, canManage, takesChanges } = await requireBase(id, baseId);
  const diagram = await getBaseDiagram(actor, baseId);
  if (!diagram) notFound();
  if (!diagram.tables.length) {
    return (
      <EmptyState title="Noch keine Tabellen">
        Sobald die Base Tabellen hat, zeigt diese Seite, wie sie zusammenhängen.
      </EmptyState>
    );
  }
  return (
    <RelationsEditor
      workspaceId={id}
      baseId={baseId}
      diagram={diagram}
      editable={
        canManage && takesChanges ? await editableFields(actor, diagram) : null
      }
    />
  );
}
