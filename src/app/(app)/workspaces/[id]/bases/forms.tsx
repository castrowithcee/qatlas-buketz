"use client";

import { useActionState } from "react";
import { Field, Notice, SubmitButton, TextArea } from "@/app/_ui/form";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  BASE_NAME_MAX_LENGTH,
} from "@/lib/bases/rules";
import { createBaseAction } from "./actions";

export function CreateBaseForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createBaseAction, null);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="workspaceId" value={workspaceId} />
      <Field
        label="Name"
        name="name"
        defaultValue={state?.entered?.name}
        autoComplete="off"
        required
        maxLength={BASE_NAME_MAX_LENGTH}
      />
      <TextArea
        label="Beschreibung (optional)"
        name="description"
        defaultValue={state?.entered?.description}
        maxLength={BASE_DESCRIPTION_MAX_LENGTH}
      />
      {state && <Notice tone={state.tone}>{state.message}</Notice>}
      <SubmitButton busy={pending}>Base anlegen</SubmitButton>
    </form>
  );
}
