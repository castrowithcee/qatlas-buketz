"use client";

import { useActionState, useId } from "react";
import { Button } from "@/app/_ui/button";
import { Select } from "@/app/_ui/choice";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import {
  GROUP_DESCRIPTION_MAX_LENGTH,
  GROUP_NAME_MAX_LENGTH,
} from "@/lib/groups/rules";
import {
  addGroupMemberAction,
  changeGroupAction,
  createGroupAction,
  deleteGroupAction,
} from "./actions";

function NameAndDescription({
  name,
  description,
}: {
  name?: string;
  description?: string;
}) {
  return (
    <>
      <Field
        label="Name"
        name="name"
        defaultValue={name}
        autoComplete="off"
        required
        maxLength={GROUP_NAME_MAX_LENGTH}
      />
      <TextArea
        label="Beschreibung (optional)"
        name="description"
        defaultValue={description}
        maxLength={GROUP_DESCRIPTION_MAX_LENGTH}
      />
    </>
  );
}

export function CreateGroupForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createGroupAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <NameAndDescription {...state?.entered} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Gruppe anlegen</SubmitButton>
    </form>
  );
}

type GroupRef = { workspaceId: string; groupId: string };

export function ChangeGroupForm({
  workspaceId,
  groupId,
  version,
  name,
  description,
}: GroupRef & { version: number; name: string; description: string }) {
  const [state, action, pending] = useActionState(changeGroupAction, null);
  const { shown, form } = useDraft(
    { version, name, description },
    {
      answer: state,
      unsaved: state?.entered && { version, ...state.entered },
      fields: (next) => ({
        name: [next.name],
        description: [next.description],
      }),
    },
  );
  return (
    <form {...form} action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="version" value={shown.version} />
      <NameAndDescription name={shown.name} description={shown.description} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}

/** Asks before the group is deleted. */
export function DeleteGroupSheet({
  workspaceId,
  groupId,
  version,
  name,
  onClose,
}: GroupRef & { version: number; name: string; onClose: () => void }) {
  const [state, action, pending] = useActionState(deleteGroupAction, null);
  const formId = useId();
  return (
    <Sheet
      title="Gruppe löschen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" form={formId} look="danger" disabled={pending}>
            Löschen
          </Button>
        </>
      }
    >
      <form id={formId} action={action} className="flex flex-col gap-2">
        <input type="hidden" name="workspaceId" value={workspaceId} />
        <input type="hidden" name="groupId" value={groupId} />
        <input type="hidden" name="version" value={version} />
        <p className="text-sm wrap-anywhere">
          „{name}“ wird gelöscht. Ihre Mitglieder verlieren den Zugriff, den sie
          nur über diese Gruppe haben.
        </p>
        {state && <Notice tone={state.tone}>{state.message}</Notice>}
      </form>
    </Sheet>
  );
}

/** `candidates` are the members of the workspace who are not in the group. */
export function AddGroupMemberForm({
  workspaceId,
  groupId,
  candidates,
}: GroupRef & { candidates: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(addGroupMemberAction, null);
  return (
    <div className="flex flex-col gap-4">
      {candidates.length === 0 ? (
        <p className="text-muted text-sm">
          Alle Mitglieder des Workspace sind schon in dieser Gruppe.
        </p>
      ) : (
        <form action={action} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="groupId" value={groupId} />
          <div className="min-w-0 flex-1 basis-40">
            <Select
              label="Person"
              hideLabel
              name="userId"
              options={candidates}
              empty="Person wählen"
              required
            />
          </div>
          <Button type="submit" disabled={pending}>
            Hinzufügen
          </Button>
        </form>
      )}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </div>
  );
}
