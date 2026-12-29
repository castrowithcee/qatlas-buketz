"use client";

import { useActionState, useId, useState, useTransition } from "react";
import { Button } from "@/app/_ui/button";
import { useDraft } from "@/app/_ui/draft";
import { Field, Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import { PeopleButton } from "@/app/_ui/people-button";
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
  type GroupState,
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

/** Adds members of the workspace, and makes some of the group its leads. */
export function AddGroupPeople({ workspaceId, groupId }: GroupRef) {
  const [state, setState] = useState<GroupState>(null);
  const [pending, start] = useTransition();
  function run(action: typeof addGroupMemberAction, userId: string) {
    const form = new FormData();
    const sent = { workspaceId, groupId, userId, lead: "true" };
    for (const [name, text] of Object.entries(sent)) form.set(name, text);
    setState(null);
    start(async () => {
      const answer = await action(null, form);
      start(() => setState(answer));
    });
  }
  return (
    <div className="flex flex-col gap-2.5 text-sm">
      <div className="flex flex-wrap gap-2">
        <PeopleButton
          people={{ scope: { kind: "group_member", groupId } }}
          icon="userPlus"
          isBusy={pending}
          onPick={(id) => run(addGroupMemberAction, id)}
        >
          Person hinzufügen
        </PeopleButton>
        <PeopleButton
          people={{ scope: { kind: "group_lead", groupId } }}
          icon="shield"
          isBusy={pending}
          onPick={(id) => run(changeGroupLeadAction, id)}
        >
          Leitung geben
        </PeopleButton>
      </div>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
    </div>
  );
}
