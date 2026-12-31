import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireBaseTables } from "../base";
import { loadRules } from "./rule-data";
import { RuleScreen } from "./rule-screen";

export const metadata: Metadata = { title: "Regeln – Qatlas One" };

export default async function BaseRulesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, baseId } = await params;
  const { session, actor, takesChanges, tables } = await requireBaseTables(
    id,
    baseId,
  );
  const data = await loadRules(actor, id, baseId, tables);
  if (data === "not_found") notFound();
  const { tabelle, knopf } = await searchParams;
  return (
    <RuleScreen
      workspaceId={id}
      baseId={baseId}
      selfId={session.user.id}
      takesChanges={takesChanges}
      button={
        typeof tabelle === "string" && typeof knopf === "string"
          ? { tableId: tabelle, fieldId: knopf }
          : undefined
      }
      // Not a 404: whoever loses the right with an open window keeps what was entered there.
      data={data === "forbidden" ? null : data}
    />
  );
}
