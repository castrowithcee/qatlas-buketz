"use client";

import { useActionState, useId, useState } from "react";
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
  changeGroupLeadAction,
  createGroupAction,
  deleteGroupAction,
  removeGroupMemberAction,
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

/** A button that asks before the group is deleted. */
export function DeleteGroupButton({
  workspaceId,
  groupId,
  version,
  name,
}: GroupRef & { version: number; name: string }) {
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState(deleteGroupAction, null);
  const formId = useId();
  return (
    <>
      <Button
        look="danger"
        onClick={() => setOpen(true)}
        className="self-start text-sm"
      >
        Gruppe löschen
      </Button>
      {open && (
        <Sheet
          title="Gruppe löschen"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button onClick={() => setOpen(false)}>Abbrechen</Button>
              <Button
                type="submit"
                form={formId}
                look="danger"
                disabled={pending}
              >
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
              „{name}“ wird gelöscht. Ihre Mitglieder verlieren den Zugriff, den
              sie nur über diese Gruppe haben.
            </p>
            {state && <Notice tone={state.tone}>{state.message}</Notice>}
          </form>
        </Sheet>
      )}
    </>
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
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="workspaceId" value={workspaceId} />
          <input type="hidden" name="groupId" value={groupId} />
          <Select
            label="Mitglied des Workspace"
            name="userId"
            options={candidates}
            empty="Bitte wählen"
            required
          />
          <SubmitButton busy={pending}>Aufnehmen</SubmitButton>
        </form>
      )}
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </div>
  );
}

export function GroupLeadForm({
  workspaceId,
  groupId,
  userId,
  name,
  lead,
}: GroupRef & { userId: string; name: string; lead: boolean }) {
  const [state, action, pending] = useActionState(changeGroupLeadAction, null);
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="lead" value={String(!lead)} />
      <Button type="submit" disabled={pending} className="self-start text-sm">
        {lead ? "Leitung beenden" : "Leitung geben"}
        <span className="sr-only">: {name}</span>
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}

export function RemoveGroupMemberForm({
  workspaceId,
  groupId,
  userId,
  name,
}: GroupRef & { userId: string; name: string }) {
  const [state, action, pending] = useActionState(
    removeGroupMemberAction,
    null,
  );
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="userId" value={userId} />
      <Button type="submit" disabled={pending} className="self-start text-sm">
        Entfernen<span className="sr-only">: {name}</span>
      </Button>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </form>
  );
}
