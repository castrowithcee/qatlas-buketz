"use client";

import { useActionState } from "react";
import { Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton } from "@/app/_ui/form";
import { groupCircle } from "@/app/_ui/group-circle";
import type { ListedCatalog } from "@/lib/catalogs/rules";
import type { NewPlaceGroups } from "@/lib/groups";
import { createProjectAction } from "./actions";

/** The lists of the workspace to begin with, the default one in front. */
export type NewProjectListChoice = Record<
  ListedCatalog,
  { id: string; name: string }[]
>;
/** Whether there is anything to choose. */
export const hasListChoice = (lists: NewProjectListChoice | null | undefined) =>
  !!lists && (lists.statuses.length > 1 || lists["task-types"].length > 1);

const LIST_FIELDS = [
  { catalog: "statuses", name: "statusListId", label: "Statusliste" },
  { catalog: "task-types", name: "typeListId", label: "Typenliste" },
] as const;

export function CreateProjectForm({
  workspaceId,
  choice,
  lists,
}: {
  workspaceId: string;
  /** The actor's own groups and their possible roles, the weakest first. */
  choice?: NewPlaceGroups | null;
  lists?: NewProjectListChoice | null;
}) {
  const [state, action, pending] = useActionState(createProjectAction, null);
  const empty = {
    name: "",
    groupId: "",
    roleId: choice?.roles[0]?.id ?? "",
    statusListId: lists?.statuses[0]?.id ?? "",
    typeListId: lists?.["task-types"][0]?.id ?? "",
  };
  const { shown, form } = useDraft(empty, {
    answer: state,
    unsaved:
      state?.entered === undefined
        ? null
        : {
            name: state.entered,
            groupId: state.enteredGroup ?? "",
            roleId: state.enteredRole || empty.roleId,
            statusListId: state.enteredLists?.statuses || empty.statusListId,
            typeListId: state.enteredLists?.["task-types"] || empty.typeListId,
          },
    fields: (next) => ({
      name: [next.name],
      groupId: [next.groupId],
      roleId: [next.roleId],
      statusListId: [next.statusListId],
      typeListId: [next.typeListId],
    }),
  });
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <Field
        label="Name"
        name="name"
        defaultValue={shown.name}
        required
        maxLength={100}
      />
      {choice && choice.groups.length > 0 && (
        <>
          <Select
            label="Verantwortliche Gruppe (optional)"
            name="groupId"
            defaultValue={shown.groupId}
            options={choice.groups.map((group) => ({
              id: group.id,
              // The option names who gets access, so that it shows before creating without JavaScript.
              name: groupCircle(group),
            }))}
            empty="Keine"
          />
          <Select
            label="Rolle der Gruppe im Projekt"
            name="roleId"
            defaultValue={shown.roleId}
            options={choice.roles}
          />
          <p className="text-muted text-sm">
            Mit einer Gruppe erhalten alle ihre Mitglieder, auch Externe,
            Zugriff in dieser Rolle. Wer sie leitet, verwaltet das Projekt. Ohne
            Gruppe gilt die Rolle nicht.
          </p>
        </>
      )}
      {LIST_FIELDS.map(
        ({ catalog, name, label }) =>
          lists &&
          lists[catalog].length > 1 && (
            <Select
              key={catalog}
              label={label}
              name={name}
              defaultValue={shown[name]}
              options={lists[catalog].map(({ id, name }, at) => ({
                ...{ id, name },
                detail: at === 0 ? "Standard" : undefined,
              }))}
            />
          ),
      )}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Projekt anlegen</SubmitButton>
    </form>
  );
}
