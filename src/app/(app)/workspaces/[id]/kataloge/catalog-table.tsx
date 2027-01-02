"use client";

import type { CatalogEntry } from "@/lib/catalogs";
import {
  ENTRY_NAME_MAX_LENGTH,
  hasColor,
  LISTED_CATALOGS,
  STATUS_CATEGORIES,
  type Catalog,
} from "@/lib/catalogs/rules";
import { Select } from "@/app/_ui/choice";
import { COLOR_OPTIONS, ColorDot, ColorSelect } from "@/app/_ui/color";
import { EntryTable, NewEntryRow, type Outcome } from "@/app/_ui/entry-table";
import { statusMark, StatusSign } from "@/app/_ui/status";
import {
  changeCatalogEntryAction,
  createCatalogEntryAction,
  deleteCatalogEntryAction,
  type Removal,
} from "./actions";
import { useEntryDeletion } from "./delete-entry";
import { CATEGORY_LABELS } from "./labels";

/** Where the changes go; the forms name the catalog and the entry or what is new. */
export type CatalogActions = {
  create: (form: FormData) => Outcome;
  change: (form: FormData) => Outcome;
  /** Of statuses and types. */
  remove: (form: FormData) => Promise<Removal>;
};
const ACTIONS: CatalogActions = {
  create: createCatalogEntryAction,
  change: changeCatalogEntryAction,
  remove: deleteCatalogEntryAction,
};

/** One catalog in the table of entries, or one list of it. */
export function CatalogTable({
  workspaceId,
  catalog,
  title,
  nameTitle,
  entries,
  canManage,
  adding,
  onCloseAdding,
  actions = ACTIONS,
}: {
  workspaceId: string;
  catalog: Catalog;
  title: string;
  nameTitle: string;
  entries: CatalogEntry[];
  canManage: boolean;
  adding: boolean;
  onCloseAdding: () => void;
  actions?: CatalogActions;
}) {
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(values)) data.set(name, value);
    data.set("workspaceId", workspaceId);
    data.set("catalog", catalog);
    return data;
  };
  const change = (
    entry: CatalogEntry,
    values: Record<string, string>,
    version = entry.version,
  ) =>
    actions.change(
      form({ ...values, entryId: entry.id, version: String(version) }),
    );
  const { remove, sheet } = useEntryDeletion(entries, actions.remove);
  const isListed = LISTED_CATALOGS.some((listed) => listed === catalog);

  const table = (
    <EntryTable<CatalogEntry>
      label={title}
      nameTitle={nameTitle}
      rows={entries}
      maxLength={ENTRY_NAME_MAX_LENGTH}
      icon={
        catalog === "statuses"
          ? (entry) => (
              <StatusSign
                mark={statusMark(entries, entry.id, entry.category!)}
                color={entry.color}
              />
            )
          : hasColor(catalog)
            ? (entry) => <ColorDot color={entry.color!} />
            : undefined
      }
      columns={
        catalog === "statuses"
          ? [
              {
                key: "category",
                title: "Kategorie",
                keep: true,
                render: (entry) =>
                  CATEGORY_LABELS[entry.category!] +
                  (entry.isDefaultDone ? ", Checkbox" : ""),
              },
            ]
          : []
      }
      {...(canManage && {
        rename: (entry, name, version) => change(entry, { name }, version),
        move: (entry, after) => change(entry, { after: after ?? "" }),
        setActive: (entry, active) => change(entry, { active: String(active) }),
        remove: isListed
          ? (entry) =>
              remove(
                entry,
                form({ entryId: entry.id, version: String(entry.version) }),
              )
          : undefined,
        actions: (entry) => [
          ...(hasColor(catalog)
            ? COLOR_OPTIONS.map(({ id, name }) => ({
                id: `color:${id}`,
                group: "Farbe",
                checked: entry.color === id,
                label: (
                  <span className="flex items-center gap-2">
                    <ColorDot color={id} />
                    {name}
                  </span>
                ),
                run: () => change(entry, { color: id }),
              }))
            : []),
          ...(entry.active && entry.category === "done" && !entry.isDefaultDone
            ? [
                {
                  id: "default",
                  label: "Als Erledigt-Status",
                  icon: "check" as const,
                  run: () => change(entry, { default: "on" }),
                },
              ]
            : []),
        ],
      })}
      footer={
        adding && (
          <NewEntryRow
            maxLength={ENTRY_NAME_MAX_LENGTH}
            taken={entries.map(({ name }) => name)}
            add={(data) => {
              data.set("workspaceId", workspaceId);
              data.set("catalog", catalog);
              return actions.create(data);
            }}
            onClose={onCloseAdding}
          >
            {catalog === "statuses" && (
              <Select
                label="Kategorie (bleibt danach fest)"
                name="category"
                options={STATUS_CATEGORIES.map((id) => ({
                  id,
                  name: CATEGORY_LABELS[id],
                }))}
              />
            )}
            {hasColor(catalog) && <ColorSelect />}
          </NewEntryRow>
        )
      }
    />
  );
  return (
    <>
      {table}
      {sheet}
    </>
  );
}
