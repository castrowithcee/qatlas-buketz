import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EmptyState } from "@/app/_ui/empty-state";
import { HISTORY_PAGE, type Query } from "@/app/_ui/history/items";
import { daysLabel } from "@/app/_ui/trash-days";
import { baseHistoryPath } from "@/lib/auth/routes";
import {
  getBaseHistoryChoices,
  listBaseHistory,
  listBaseUndos,
} from "@/lib/bases";
import { checkPeople } from "@/lib/people";
import { hasPlacePermission } from "@/lib/permissions";
import { requireBaseTables } from "../base";
import { askedFilter, toHistoryFilter } from "./filter";
import { HistoryFilterForm } from "./history-filter";
import { HistoryLines } from "./history-lines";
import { RunningUndos } from "./undo";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function BaseHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, baseId } = await params;
  const { actor, takesChanges, tables } = await requireBaseTables(id, baseId);
  const asked = askedFilter(await searchParams);
  const [lines, choices, people, undos, mayEdit] = await Promise.all([
    listBaseHistory(actor, baseId, {
      ...toHistoryFilter(asked),
      limit: HISTORY_PAGE,
      after: null,
    }),
    getBaseHistoryChoices(actor, baseId),
    checkPeople(
      actor,
      { kind: "base_history", baseId },
      asked.person ? [asked.person] : [],
    ),
    listBaseUndos(actor, baseId),
    hasPlacePermission("base", actor, baseId, "project.edit"),
  ]);
  // Without the right to the history the page is not there, as with the one of a task.
  if (lines.status !== "ok" || choices.status !== "ok") notFound();
  const path = baseHistoryPath(id, baseId);
  const isFiltered = Object.keys(asked).length > 0;
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">Verlauf</h2>
      <HistoryFilterForm
        path={path}
        baseId={baseId}
        asked={asked}
        tables={tables.map(({ id, name }) => ({ id, name }))}
        people={people.map(({ id, name }) => ({ id, name }))}
        agents={choices.agents}
      />
      {undos.status === "ok" && (
        <RunningUndos baseId={baseId} items={undos.items} />
      )}
      {lines.items.length === 0 ? (
        isFiltered ? (
          <EmptyState title="Nichts gefunden">
            Zu diesem Filter gibt es im Verlauf nichts.
          </EmptyState>
        ) : (
          <EmptyState title="Noch nichts passiert">
            Sobald jemand Einträge anlegt oder ändert, steht es hier.
          </EmptyState>
        )
      ) : (
        <HistoryLines
          // Another filter is another list.
          key={JSON.stringify(asked)}
          workspaceId={id}
          baseId={baseId}
          canUndo={mayEdit && takesChanges}
          first={{ items: lines.items, next: lines.next }}
          filter={asked}
          now={new Date().toISOString()}
        />
      )}
      {choices.days !== undefined && (
        <p className="text-muted text-sm">
          {choices.days === null
            ? "Der Verlauf wird unbegrenzt aufbewahrt."
            : `Der Verlauf wird ${daysLabel(choices.days)} aufbewahrt.`}
        </p>
      )}
    </div>
  );
}
