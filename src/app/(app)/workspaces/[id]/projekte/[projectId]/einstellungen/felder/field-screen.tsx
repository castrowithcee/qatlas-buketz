"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { EntryTable } from "@/app/_ui/entry-table";
import { ChangeFieldForm } from "@/app/_ui/field-admin";
import { ConvertFieldForm } from "@/app/_ui/field-conversion";
import {
  FIELD_WORDS,
  fieldFilter,
  FieldNoScript,
  FieldSearchBar,
  NewFieldRow,
  NO_SEARCH,
} from "@/app/_ui/field-table";
import { FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { formatFieldValue } from "@/app/_ui/field-value";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import { ENTRY_NAME_MAX_LENGTH } from "@/lib/catalogs/rules";
import type { FieldTarget, ProjectFieldWithOptions } from "@/lib/fields";
import { hasOptions, type FieldValue } from "@/lib/fields/value";
import {
  changeEntryAction,
  changeFieldAction,
  changeOptionAction,
  convertFieldAction,
  createFieldAction,
  createOptionAction,
  moveFieldAction,
} from "./actions";
import {
  DeletableFieldValues,
  useFieldDeletion,
} from "../../../../felder/delete-field";
import { AddFieldForm, BindingForm, ValueForm } from "./forms";

export type Section = {
  target: FieldTarget;
  title: string;
  intro: string;
  fields: ProjectFieldWithOptions[];
  /** Fields that can still be added. */
  addable: { id: string; name: string }[];
};

const formOf = (form: FormData, values: Record<string, string>) => {
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  return form;
};

/** A field as a row: the version is the one of the definition, which renaming changes. */
const rowOf = (field: ProjectFieldWithOptions) => ({
  ...field,
  version: field.definitionVersion,
  bindingVersion: field.version,
  active: !field.archived,
});
type Row = ReturnType<typeof rowOf>;

const origin = (row: Row) =>
  row.own ? "nur dieses Projekt" : "aus dem Workspace";

export function ProjectFieldScreen({
  workspaceId,
  projectId,
  projectVersion,
  values,
  people,
  canManage,
  canEdit,
  canManageShared,
  sections,
}: {
  workspaceId: string;
  projectId: string;
  projectVersion: number;
  values: Record<string, FieldValue>;
  /** Whom the defaults and the values of the project name. */
  people: { id: string; name: string }[];
  canManage: boolean;
  canEdit: boolean;
  /** May manage the fields of the workspace catalog. */
  canManageShared: boolean;
  sections: Section[];
}) {
  const [search, setSearch] = useState(NO_SEARCH);
  const [adding, setAdding] = useState<FieldTarget>();
  const [openId, setOpenId] = useState<string>();
  const deletion = useFieldDeletion(workspaceId);
  const open = sections
    .flatMap(({ fields }) => fields)
    .map(rowOf)
    .find((row) => row.id === openId);

  const shown = (row: Row, value: FieldValue) =>
    formatFieldValue(
      row.type,
      value,
      row.type === "person" ? people : row.options,
    ) ?? "Leer";
  const change = (
    row: Row,
    changed: Record<string, string>,
    version = row.version,
  ) =>
    changeEntryAction(
      formOf(new FormData(), {
        ...changed,
        workspaceId,
        fieldId: row.fieldId,
        version: String(version),
      }),
    );

  return (
    <>
      {sections.some(({ fields }) => fields.length > 0) && (
        <FieldSearchBar search={search} onChange={setSearch} />
      )}
      {sections.map(({ target, title, intro, fields, addable }) => (
        <section key={target} className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-muted text-sm">{intro}</p>
          <EntryTable<Row>
            label={title}
            nameTitle="Feld"
            rows={fields.map(rowOf)}
            maxLength={ENTRY_NAME_MAX_LENGTH}
            words={FIELD_WORDS}
            filter={fieldFilter(search)}
            icon={() => <Icon name="columns" className="size-4" />}
            columns={[
              {
                key: "type",
                title: "Typ",
                keep: true,
                render: (row) => FIELD_TYPE_LABELS[row.type],
              },
              {
                key: "origin",
                title: "Herkunft",
                render: (row) =>
                  origin(row) + (row.required ? ", Pflichtfeld" : ""),
              },
              ...(target === "project"
                ? [
                    {
                      key: "value",
                      title: "Wert",
                      keep: true,
                      render: (row: Row) => (
                        <span className="block truncate">
                          {shown(row, values[row.fieldId] ?? null)}
                        </span>
                      ),
                    },
                  ]
                : []),
            ]}
            below={(row) => (
              <FieldNoScript
                description={row.description}
                options={row.options}
                more={`Standardwert: ${shown(row, row.defaultValue)}`}
              />
            )}
            open={(row) => setOpenId(row.id)}
            changeable={(row) => row.own}
            {...((canManage || (canEdit && target === "project")) && {
              actions: (row: Row) => [
                {
                  id: "details",
                  label: "Details",
                  icon: "details" as const,
                  run: () => setOpenId(row.id),
                },
                ...(canManage && row.own
                  ? [
                      {
                        id: "delete",
                        label: "Löschen",
                        icon: "trash" as const,
                        danger: true,
                        // The version of a row is the one of the definition.
                        run: () => deletion.remove({ ...row, id: row.fieldId }),
                      },
                    ]
                  : []),
              ],
            })}
            {...(canManage && {
              rename: (row, name, version) => change(row, { name }, version),
              setActive: (row, active) =>
                change(row, { archived: String(!active) }),
              move: (row, after) =>
                moveFieldAction(
                  formOf(new FormData(), {
                    projectId,
                    bindingId: row.id,
                    version: String(row.bindingVersion),
                    after: after ?? "",
                  }),
                ),
            })}
            footer={
              adding === target && (
                <div className="flex flex-col gap-4">
                  <AddFieldForm
                    projectId={projectId}
                    target={target}
                    fields={addable}
                  />
                  <div className="flex flex-col gap-2">
                    <h3 className="text-sm font-semibold">
                      Neues Feld nur für dieses Projekt
                    </h3>
                    <NewFieldRow
                      taken={fields.map(({ name }) => name)}
                      add={(form) =>
                        createFieldAction(
                          formOf(form, { workspaceId, projectId, target }),
                        )
                      }
                      onClose={() => setAdding(undefined)}
                    />
                  </div>
                </div>
              )
            }
          />
          {canManage && adding !== target && (
            <Button
              look="quiet"
              icon="plus"
              aria-label={`${title}: Feld hinzufügen`}
              onClick={() => setAdding(target)}
              className="self-start text-sm noscript:hidden"
            >
              Feld
            </Button>
          )}
        </section>
      ))}
      {open && (
        <Sheet
          key={open.id}
          title={open.name}
          onClose={() => setOpenId(undefined)}
          wide
        >
          <p className="text-muted text-sm">
            {FIELD_TYPE_LABELS[open.type]}, {origin(open)}
            {open.required && ", Pflichtfeld"}
            {open.archived && ", archiviert"}
          </p>
          {!(open.own && canManage) && open.description && (
            <p className="text-sm wrap-anywhere whitespace-pre-wrap">
              {open.description}
            </p>
          )}
          {open.target === "project" &&
            (canEdit && !open.archived ? (
              <ValueForm
                // A converted field gets other inputs.
                key={open.type}
                projectId={projectId}
                version={projectVersion}
                fieldId={open.fieldId}
                name={open.name}
                value={values[open.fieldId] ?? null}
                type={open.type}
                options={open.options}
                people={people}
              />
            ) : (
              <p className="text-sm break-words whitespace-pre-wrap">
                Wert: {shown(open, values[open.fieldId] ?? null)}
              </p>
            ))}
          {!canManage && (
            <p className="text-sm break-words">
              Standardwert: {shown(open, open.defaultValue)}
            </p>
          )}
          {canManage && !open.archived && (
            <BindingForm
              key={open.type}
              projectId={projectId}
              bindingId={open.id}
              version={open.bindingVersion}
              name={open.name}
              required={open.required}
              alwaysShown={
                open.target === "task" ? open.alwaysShown : undefined
              }
              defaultValue={open.defaultValue}
              type={open.type}
              options={open.options}
              people={people}
            />
          )}
          {open.own && canManage && (
            <ChangeFieldForm
              action={changeFieldAction}
              hidden={{ workspaceId }}
              field={{
                id: open.fieldId,
                name: open.name,
                description: open.description,
                archived: open.archived,
                version: open.definitionVersion,
              }}
            />
          )}
          {hasOptions(open.type) && (
            <DeletableFieldValues
              workspaceId={workspaceId}
              fieldId={open.fieldId}
              key={open.id}
              label="Werte"
              values={open.options}
              {...(open.own &&
                canManage && {
                  create: (form: FormData) =>
                    createOptionAction(
                      formOf(form, { workspaceId, fieldId: open.fieldId }),
                    ),
                  change: (form: FormData) =>
                    changeOptionAction(
                      formOf(form, { workspaceId, fieldId: open.fieldId }),
                    ),
                })}
            />
          )}
          {!open.archived && (open.own ? canManage : canManageShared) && (
            <ConvertFieldForm
              action={convertFieldAction}
              workspaceId={workspaceId}
              field={{ id: open.fieldId, name: open.name, type: open.type }}
            />
          )}
        </Sheet>
      )}
      {deletion.sheet}
    </>
  );
}
