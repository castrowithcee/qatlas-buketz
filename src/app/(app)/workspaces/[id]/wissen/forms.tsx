"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "@/lib/teamspaces/rules";
import { createTeamspaceAction } from "./actions";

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
