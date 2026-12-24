import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { toSearchParams } from "@/app/_ui/display-options";
import { EmptyState } from "@/app/_ui/empty-state";
import { baseTablePath, ENTRY_PARAM } from "@/lib/auth/routes";
import { resolveBaseOptions } from "@/lib/bases";
import { maxFileBytes } from "@/lib/files";
import { hasPlacePermission } from "@/lib/permissions";
import { requireBaseTables } from "../../base";
import { TableBar, TableLink } from "../../table-bar";
import { loadFields, loadFirst, loadViews } from "./data";
import { EntryMarkdown } from "./entry-markdown";
import { EntryTable } from "./entry-table";
import { EntryViews } from "./entry-views";
import { loadShownFields } from "./felder/shown-fields";
import { entryViewAction } from "./view-actions";
import { readAddress, shownDisplay } from "./view-options";

export const metadata: Metadata = { title: "Tabelle – Buketz" };

export default async function BaseTablePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; baseId: string; tableId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, baseId, tableId } = await params;
  const { actor, base, tables, canManage } = await requireBaseTables(
    id,
    baseId,
  );
  const table = tables.find((entry) => entry.id === tableId);
  if (!table) notFound();
  const path = baseTablePath(id, baseId, tableId);
  const query = toSearchParams(await searchParams);
  const asked = readAddress(query);
  const [fields, resolved, mayEdit, mayComment] = await Promise.all([
    loadFields(actor, baseId, tableId),
    resolveBaseOptions(actor, baseId, tableId, asked.options),
    hasPlacePermission("base", actor, baseId, "project.edit"),
    hasPlacePermission("base", actor, baseId, "project.comment"),
  ]);
  if (!fields || !resolved) notFound();
  const { options } = resolved;
  const manages = canManage && !base.archived;
  const [items, first, managed] = await Promise.all([
    loadViews(actor, baseId, tableId, fields, path),
    loadFirst(actor, baseId, tableId, options, fields, query.get(ENTRY_PARAM)),
    manages ? loadShownFields(actor, baseId, tableId, true) : null,
  ]);
  if (!items || !first) notFound();

  // A view that is gone and one the actor does not see are the same.
  const view = items.find((item) => item.id === asked.view);
  const place = { workspaceId: id, baseId, tableId };
  return (
    <>
      <h2 className="sr-only">{table.name}</h2>
      <EntryViews
        key={tableId}
        path={path}
        act={entryViewAction.bind(null, place)}
        fields={fields}
        people={first === "too_slow" ? [] : first.people}
        managed={managed && { place, ...managed }}
        options={shownDisplay(
          {
            options,
            view: view?.id,
            presentation:
              asked.presentation ??
              (view?.presentation === "list" ? "list" : "table"),
          },
          fields,
        )}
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
            canImport={mayEdit && !base.archived}
          />
        }
        beside={<TableLink {...place} to="fields" className="max-md:hidden" />}
      >
        {table.description !== "" && (
          <p className="text-muted max-w-2xl text-sm wrap-anywhere whitespace-pre-wrap">
            {table.description}
          </p>
        )}
        {first === "too_slow" ? (
          <EmptyState title="Die Berechnung dauert zu lange">
            Filter, Sortierung oder Gruppen brauchen eine Formel für zu viele
            Einträge. Verkleinere den Filter oder vereinfache die Formel.
          </EmptyState>
        ) : (
          <EntryTable
            place={{ accountId: actor.accountId, ...place }}
            canEdit={mayEdit && !base.archived}
            canComment={mayComment && !base.archived}
            fields={fields}
            first={first}
            options={options}
            maxBytes={maxFileBytes()}
            tableName={table.name}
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
        )}
      </EntryViews>
    </>
  );
}
