import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ColorDot } from "@/app/_ui/color";
import {
  ChangeFieldForm,
  CreateFieldForm,
  FieldOptions,
} from "@/app/_ui/field-admin";
import { ConvertFieldForm } from "@/app/_ui/field-conversion";
import { FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import { formatFieldValue } from "@/app/_ui/field-value";
import { projectSettingsPath } from "@/lib/auth/routes";
import {
  getProjectFields,
  getWorkspaceFields,
  hasOptions,
  listBindableFields,
  listProjectFieldAccounts,
  type FieldTarget,
  type ProjectFieldWithOptions,
} from "@/lib/fields";
import { hasProjectPermission } from "@/lib/permissions";
import { getTaskView } from "@/lib/tasks";
import { requireProject } from "../../project";
import {
  changeFieldAction,
  changeOptionAction,
  convertFieldAction,
  createFieldAction,
  createOptionAction,
} from "./actions";
import { AddFieldForm, BindingForm, OrderForm, ValueForm } from "./forms";

export const metadata: Metadata = { title: "Felder – Buketz" };

const SECTIONS: { target: FieldTarget; title: string; intro: string }[] = [
  {
    target: "task",
    title: "Felder der Aufgaben",
    intro: "Jede Aufgabe des Projekts trägt diese Felder.",
  },
  {
    target: "project",
    title: "Felder des Projekts",
    intro: "Angaben zum Projekt selbst.",
  },
];

type Context = {
  workspaceId: string;
  projectId: string;
  projectVersion: number;
  values: Record<string, ProjectFieldWithOptions["defaultValue"]>;
  people: { id: string; name: string }[];
  canManage: boolean;
  canEdit: boolean;
  /** May manage the fields of the workspace catalog. */
  canManageShared: boolean;
};

export default async function ProjectFieldsPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  const [canManage, canEdit, catalog, bindable, view, accounts, ...lists] =
    await Promise.all([
      hasProjectPermission(actor, projectId, "project.manage"),
      hasProjectPermission(actor, projectId, "project.edit"),
      getWorkspaceFields(actor, id),
      listBindableFields(actor, projectId),
      getTaskView(actor, projectId, null),
      listProjectFieldAccounts(actor, projectId),
      ...SECTIONS.map(({ target }) =>
        getProjectFields(actor, projectId, target),
      ),
    ]);
  const people = [...(view?.people ?? [])];
  for (const account of accounts) {
    if (!people.some((person) => person.id === account.id)) {
      people.push({ ...account, assignable: false });
    }
  }
  const context: Context = {
    workspaceId: id,
    projectId,
    projectVersion: project.version,
    values: project.customFields,
    people,
    canManage,
    canEdit,
    canManageShared: catalog?.denied === null,
  };

  return (
    <>
      <Link
        href={projectSettingsPath(id, projectId)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zu den Einstellungen
      </Link>
      {SECTIONS.map(({ target, title, intro }, section) => {
        const fields = lists[section]!;
        const bound = new Set(fields.map(({ fieldId }) => fieldId));
        const addable = bindable
          .filter((field) => !bound.has(field.id))
          .map((field) => ({
            id: field.id,
            name: `${field.name} (${FIELD_TYPE_LABELS[field.type]}${field.projectId ? ", nur dieses Projekt" : ""})`,
          }));
        return (
          <section key={target} className="flex flex-col gap-3">
            <h2 className="text-base font-semibold">{title}</h2>
            <p className="text-muted text-sm">{intro}</p>
            {fields.length === 0 ? (
              <p className="text-muted text-sm">Noch keine Felder.</p>
            ) : (
              <ul
                aria-label={title}
                className="divide-line border-line rounded-box divide-y border"
              >
                {fields.map((field, index) => (
                  <li key={field.id} className="flex flex-col gap-2 p-3">
                    <BoundField
                      field={field}
                      target={target}
                      {...context}
                      order={
                        canManage &&
                        fields.length > 1 && (
                          <OrderForm
                            projectId={projectId}
                            bindingId={field.id}
                            version={field.version}
                            name={field.name}
                            upAfter={
                              index === 0
                                ? undefined
                                : (fields[index - 2]?.id ?? null)
                            }
                            downAfter={fields[index + 1]?.id}
                          />
                        )
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
            {canManage && (
              <>
                <AddFieldForm
                  projectId={projectId}
                  target={target}
                  fields={addable}
                />
                <details>
                  <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
                    Neues Feld nur für dieses Projekt
                  </summary>
                  <CreateFieldForm
                    action={createFieldAction}
                    hidden={{ workspaceId: id, projectId, target }}
                  />
                </details>
              </>
            )}
          </section>
        );
      })}
    </>
  );
}

function BoundField({
  field,
  target,
  workspaceId,
  projectId,
  projectVersion,
  values,
  people,
  canManage,
  canEdit,
  canManageShared,
  order,
}: Context & {
  field: ProjectFieldWithOptions;
  target: FieldTarget;
  order: ReactNode;
}) {
  const choices = field.type === "person" ? people : field.options;
  const shown = (value: ProjectFieldWithOptions["defaultValue"]) =>
    formatFieldValue(field.type, value, choices) ?? "Leer";
  const value = values[field.fieldId] ?? null;
  const input = { type: field.type, options: field.options, people };
  return (
    <>
      <h3 className="font-semibold wrap-anywhere">{field.name}</h3>
      <p className="text-muted text-sm">
        {FIELD_TYPE_LABELS[field.type]}
        {field.own ? ", nur dieses Projekt" : ", aus dem Workspace"}
        {field.required && ", Pflichtfeld"}
        {field.archived && ", archiviert"}
      </p>
      {target === "project" &&
        (canEdit && !field.archived ? (
          <ValueForm
            // A converted field gets other inputs.
            key={field.type}
            projectId={projectId}
            version={projectVersion}
            fieldId={field.fieldId}
            name={field.name}
            value={value}
            {...input}
          />
        ) : (
          <p className="text-sm break-words whitespace-pre-wrap">
            Wert: {shown(value)}
          </p>
        ))}
      {!canManage && (
        <>
          <p className="text-sm break-words">
            Standardwert: {shown(field.defaultValue)}
          </p>
          {field.options.length > 0 && (
            <ul
              aria-label={`Optionen: ${field.name}`}
              className="flex flex-col gap-1 text-sm"
            >
              {field.options.map((option) => (
                <li key={option.id} className="flex items-center gap-2">
                  <ColorDot color={option.color} />
                  <span className="min-w-0 wrap-anywhere">
                    {option.name}
                    {!option.active && " (deaktiviert)"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {order}
      {canManage && (field.own || !field.archived) && (
        <details>
          <summary className="min-h-target flex cursor-pointer items-center text-sm underline">
            Bearbeiten
          </summary>
          <div className="flex flex-col gap-4">
            {!field.archived && (
              <BindingForm
                key={field.type}
                projectId={projectId}
                bindingId={field.id}
                version={field.version}
                name={field.name}
                required={field.required}
                defaultValue={field.defaultValue}
                {...input}
              />
            )}
            {field.own && (
              <ChangeFieldForm
                action={changeFieldAction}
                hidden={{ workspaceId }}
                field={{
                  id: field.fieldId,
                  name: field.name,
                  archived: field.archived,
                  version: field.definitionVersion,
                }}
              />
            )}
            {field.own && hasOptions(field.type) && (
              <FieldOptions
                fieldName={field.name}
                options={field.options}
                hidden={{ workspaceId, fieldId: field.fieldId }}
                createAction={createOptionAction}
                changeAction={changeOptionAction}
              />
            )}
          </div>
        </details>
      )}
      {!field.archived && (field.own ? canManage : canManageShared) && (
        <ConvertFieldForm
          action={convertFieldAction}
          workspaceId={workspaceId}
          field={{ id: field.fieldId, name: field.name, type: field.type }}
        />
      )}
    </>
  );
}
