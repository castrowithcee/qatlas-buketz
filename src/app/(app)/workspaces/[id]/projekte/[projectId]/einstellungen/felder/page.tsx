import type { Metadata } from "next";
import { FIELD_TYPE_LABELS } from "@/app/_ui/field-type-labels";
import {
  getProjectFields,
  getWorkspaceFields,
  listBindableFields,
  listProjectFieldAccounts,
  type FieldTarget,
} from "@/lib/fields";
import { hasProjectPermission } from "@/lib/permissions";
import { requireProject } from "../../project";
import { ProjectFieldScreen } from "./field-screen";

export const metadata: Metadata = { title: "Felder – Qatlas One" };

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

export default async function ProjectFieldsPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  const [canManage, canEdit, catalog, bindable, people, ...lists] =
    await Promise.all([
      hasProjectPermission(actor, projectId, "project.manage"),
      hasProjectPermission(actor, projectId, "project.edit"),
      getWorkspaceFields(actor, id),
      listBindableFields(actor, projectId),
      listProjectFieldAccounts(actor, projectId),
      ...SECTIONS.map(({ target }) =>
        getProjectFields(actor, projectId, target),
      ),
    ]);
  return (
    <ProjectFieldScreen
      workspaceId={id}
      projectId={projectId}
      projectVersion={project.version}
      values={project.customFields}
      people={people}
      canManage={canManage}
      canEdit={canEdit}
      canManageShared={catalog?.denied === null}
      sections={SECTIONS.map((section, index) => {
        const fields = lists[index]!;
        const bound = new Set(fields.map(({ fieldId }) => fieldId));
        return {
          ...section,
          fields,
          addable: bindable
            .filter((field) => !bound.has(field.id))
            .map((field) => ({
              id: field.id,
              name: `${field.name} (${FIELD_TYPE_LABELS[field.type]}${field.projectId ? ", nur dieses Projekt" : ""})`,
            })),
        };
      })}
    />
  );
}
