"use client";

import { useActionState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import {
  AddPlaceMemberForms,
  PlaceRoleForm,
  RemovePlaceMemberForm,
} from "@/app/_ui/place-member-forms";
import {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "@/lib/teamspaces/rules";
import {
  addTeamspaceMemberAction,
  archiveTeamspaceAction,
  changeTeamspaceAction,
  changeTeamspaceRoleAction,
  createTeamspaceAction,
  prepareTeamspaceMemberAction,
  removeTeamspaceMemberAction,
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
        maxLength={TEAMSPACE_NAME_MAX_LENGTH}
      />
      <TextArea
        label="Beschreibung (optional)"
        name="description"
        defaultValue={description}
        maxLength={TEAMSPACE_DESCRIPTION_MAX_LENGTH}
      />
    </>
  );
}

export function CreateTeamspaceForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createTeamspaceAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <NameAndDescription {...state?.entered} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Teamspace anlegen</SubmitButton>
    </form>
  );
}

export function ChangeTeamspaceForm({
  teamspaceId,
  version,
  name,
  description,
}: {
  teamspaceId: string;
  version: number;
  name: string;
  description: string;
}) {
  const [state, action, pending] = useActionState(changeTeamspaceAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="teamspaceId" value={teamspaceId} />
      <input type="hidden" name="version" value={version} />
      <NameAndDescription {...(state?.entered ?? { name, description })} />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Speichern</SubmitButton>
    </form>
  );
}

export function ArchiveTeamspaceForm({
  teamspaceId,
  version,
  archived,
}: {
  teamspaceId: string;
  version: number;
  archived: boolean;
}) {
  const [state, action, pending] = useActionState(archiveTeamspaceAction, null);
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="teamspaceId" value={teamspaceId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="archived" value={String(!archived)} />
      <p className="text-muted text-sm">
        {archived
          ? "Der Teamspace steht im Archiv und lässt sich zurückholen."
          : "Ein archivierter Teamspace erscheint nur noch im Archiv und lässt sich zurückholen."}
      </p>
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <Button type="submit" disabled={pending} className="self-start text-sm">
        {archived ? "Zurückholen" : "Archivieren"}
      </Button>
    </form>
  );
}

export function AddMemberForms({ teamspaceId }: { teamspaceId: string }) {
  return (
    <AddPlaceMemberForms
      place={{ teamspaceId }}
      roleLabel="Rolle im Teamspace"
      prepare={prepareTeamspaceMemberAction}
      add={addTeamspaceMemberAction}
    />
  );
}

export function ChangeRoleForm({
  teamspaceId,
  ...member
}: {
  teamspaceId: string;
  userId: string;
  roleId: string;
  roles: { id: string; name: string }[];
}) {
  return (
    <PlaceRoleForm
      place={{ teamspaceId }}
      {...member}
      action={changeTeamspaceRoleAction}
    />
  );
}

export function RemoveMemberForm({
  teamspaceId,
  userId,
}: {
  teamspaceId: string;
  userId: string;
}) {
  return (
    <RemovePlaceMemberForm
      place={{ teamspaceId }}
      userId={userId}
      action={removeTeamspaceMemberAction}
    />
  );
}
