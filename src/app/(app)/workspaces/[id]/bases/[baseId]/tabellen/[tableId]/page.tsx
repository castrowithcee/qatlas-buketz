import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { toSearchParams } from "@/app/_ui/display-options";
import { EmptyState } from "@/app/_ui/empty-state";
import { baseTablePath, ENTRY_PARAM } from "@/lib/auth/routes";
import { countEntriesWithoutAccount, resolveBaseOptions } from "@/lib/bases";
import { maxFileBytes } from "@/lib/files";
import { hasPlacePermission } from "@/lib/permissions";
import { requireBaseTables } from "../../base";
import { TableBar, TableLink } from "../../table-bar";
import { ChartControls } from "./chart-controls";
import { loadFields, loadFirst, loadFirstChart, loadViews } from "./data";
import { EntryHistoryRight } from "./entry-history-link";
import { EntryMarkdown } from "./entry-markdown";
import { EntryTable } from "./entry-table";
import { EntryViews } from "./entry-views";
import { loadShownFields } from "./felder/shown-fields";
import { entryViewAction } from "./view-actions";
import { lanesOf } from "./lanes";
import { sectionsOf } from "./lines";
import {
  fitted,
  pagePresentation,
  readAddress,
  shownDisplay,
} from "./view-options";

export const metadata: Metadata = { title: "Tabelle – Qatlas One" };

export default async function BaseTablePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string; tableId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, baseId, tableId } = await params;
  const { actor, base, tables, canManage, takesChanges } =
    await requireBaseTables(id, baseId);
  const table = tables.find((entry) => entry.id === tableId);
  if (!table) notFound();
  const path = baseTablePath(id, baseId, tableId);
  const query = toSearchParams(await searchParams);
  const asked = readAddress(query);
  const [fields, resolved, mayEdit, mayComment, mayReadHistory] =
    await Promise.all([
      loadFields(actor, baseId, tableId),
      resolveBaseOptions(actor, baseId, tableId, asked.options),
      hasPlacePermission("base", actor, baseId, "project.edit"),
      hasPlacePermission("base", actor, baseId, "project.comment"),
      hasPlacePermission("base", actor, baseId, "project.history"),
    ]);
  if (!fields || !resolved) notFound();
  const manages = canManage && takesChanges;
  const views = loadViews(actor, baseId, tableId, fields, path);
  // A view that is gone and one the actor does not see are the same.
  const viewOf = (items: Awaited<typeof views>) =>
    items?.find((item) => item.id === asked.view);
  // Only an address without a presentation has to wait for that of its view.
  const presentation =
    asked.presentation ??
    pagePresentation(asked.view && viewOf(await views)?.presentation);
  const options = fitted(resolved.options, fields, presentation);
  const firstOf = [
    actor,
    baseId,
    tableId,
    options,
    fields,
    query.get(ENTRY_PARAM),
  ] as const;
  const isOnly = asked.withoutAccount === true;
  const [items, first, managed, withoutAccount] = await Promise.all([
    views,
    presentation === "chart"
      ? loadFirstChart(...firstOf, isOnly)
      : loadFirst(...firstOf, presentation === "board", isOnly),
    manages ? loadShownFields(actor, baseId, tableId, true) : null,
    countEntriesWithoutAccount(actor, baseId, tableId),
  ]);
  if (!items || !first) notFound();

  const view = viewOf(items);
  const { group } = options;
  const laneField =
    presentation === "board" && fields.find(({ id }) => id === group?.fieldId);
  const place = { workspaceId: id, baseId, tableId };
  return (
    <>
      <h2 className="sr-only">{table.name}</h2>
      <EntryViews
        key={tableId}
        path={path}
        baseId={baseId}
        act={entryViewAction.bind(null, place)}
        fields={fields}
        people={first === "too_slow" ? [] : first.people}
        managed={managed && { place, ...managed }}
        options={shownDisplay(
          { options, view: view?.id, presentation },
          fields,
        )}
        lanes={
          laneField && first !== "too_slow"
            ? lanesOf(
                laneField,
                sectionsOf(first.stand),
                first.people,
                group?.descending,
              ).map(({ key, name, section }) => ({
                key,
                name: `${name} (${section.count})`,
              }))
            : undefined
        }
        items={items}
        unavailable={asked.view !== undefined && !view}
        canShare={mayEdit}
        before={
          <TableBar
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
            canManage={manages}
            canImport={mayEdit && takesChanges}
          />
        }
        beside={<TableLink {...place} to="fields" className="max-md:hidden" />}
      >
        {table.description !== "" && (
          <p className="text-muted max-w-2xl text-sm wrap-anywhere whitespace-pre-wrap">
            {table.description}
          </p>
        )}
        <ChartControls />
        {first === "too_slow" ? (
          <EmptyState title="Die Berechnung dauert zu lange">
            Filter, Sortierung oder Gruppen brauchen eine Formel für zu viele
            Einträge. Verkleinere den Filter oder vereinfache die Formel.
          </EmptyState>
        ) : (
          <EntryHistoryRight may={mayReadHistory}>
            <EntryTable
              place={{ accountId: actor.accountId, ...place }}
              canEdit={mayEdit && takesChanges}
              canComment={mayComment && !base.archived}
              fields={fields}
              first={first}
              options={options}
              maxBytes={maxFileBytes()}
              tableName={table.name}
              withoutAccount={{
                isOnly,
                hasSome:
                  withoutAccount.status === "ok" && withoutAccount.count > 0,
              }}
              read={
                first.entry
                  ? {
                      revision: first.entry.descriptionRevision!,
                      content: (
                        <EntryMarkdown
                          actor={actor}
                          workspaceId={id}
                          entryId={first.entry.id}
                          text={first.entry.description!}
                        />
                      ),
                    }
                  : null
              }
            />
          </EntryHistoryRight>
        )}
      </EntryViews>
    </>
  );
}
